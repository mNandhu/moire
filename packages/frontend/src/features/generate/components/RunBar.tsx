import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, FlaskConical, Loader2, Lock, Wand2 } from "lucide-react";
import { Button, Card } from "@/components/ui";
import { BatchName, CheckpointPicker, CountStepper, FixedValue, SeedControl, SizePicker } from "./fields";
import { SamplingControl } from "./SamplingControl";
import { StartImageField } from "./StartImage";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { canRunTest, testState, type RunBar as RunBarSlots } from "@/features/generate/lib/generatorRunBar";
import { GENERATORS_KEY, RejectedError, invalidateQueue, refreshModels, startTest, type ComfyModels, type Generator, type NodeError } from "@/features/generate/lib/generate";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { queueTitle, type NewEstimate } from "@/features/generate/lib/eta";
import { etaShort, formatBytes } from "@/lib/format";
import { useModelBook, usePickCheckpoint } from "@/features/generate/hooks/useModelBook";
import { planDownloads, type AskedDownload, type DownloadPlan } from "@/features/generate/lib/downloads";
import { MODEL_NAMES_KEY } from "@/features/metadata/lib/modelNamesApi";
import { DownloadDialog } from "./DownloadDialog";
import { cn } from "@/lib/cn";
import { countText, type CountMode } from "@/features/generate/lib/requests";
import { Tooltip } from "@/components/ui/Tooltip";

const NO_STRINGS: string[] = [];

/** ComfyUI's rejection: the node errors, with Refresh models / Dismiss. */
function RejectedBox({
  errors,
  onRefresh,
  onDismiss,
  refreshing,
}: {
  errors: NodeError[];
  onRefresh: () => void;
  onDismiss: () => void;
  refreshing: boolean;
}) {
  return (
    <div role="alert" className="rounded-lg border border-red-800/70 bg-red-950/30 px-3.5 py-3 text-sm">
      <div className="flex items-start gap-2 text-red-200">
        <CircleAlert size={16} className="mt-0.5 shrink-0" />
        <span>Nothing was queued</span>
      </div>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-xs">
        {errors.map((e, i) => (
          <div key={i} className="contents">
            <dt className="truncate text-red-200">
              {e.class_type ?? "Node"}{" "}
              <span className="font-mono text-2xs text-red-300/80">{e.added ? "added by Moiré" : `node ${e.node}`}</span>
            </dt>
            <dd className="font-mono text-red-300">
              <Tooltip content={e.details || undefined}>
                <span>
                  {e.input ? `${e.input}: ` : ""}
                  {e.message}
                </span>
              </Tooltip>
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 flex gap-2">
        <Button size="sm" onClick={onRefresh} disabled={refreshing}>
          Refresh models
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** The test-run gate: one image proves the output folder and the checkpoint. */
function TestRunCard({ gen, checkpoint, awaited, disabled }: {
  gen: Generator;
  checkpoint: string | null;
  /** The checkpoint has to be downloaded first. */
  awaited: boolean;
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const [errors, setErrors] = useState<NodeError[] | null>(null);
  const run = useMutation({
    mutationFn: (downloads: AskedDownload[]) => startTest(gen._id, checkpoint, downloads),
    onMutate: () => setErrors(null),
    onSuccess: (_, downloads) => {
      setPlan(null);
      // The file may go by another name now.
      if (downloads.length) void qc.invalidateQueries({ queryKey: MODEL_NAMES_KEY });
      invalidateQueue(qc);
    },
    onError: (e) => {
      if (e instanceof RejectedError) setErrors(e.nodeErrors);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: GENERATORS_KEY }),
  });
  // Asked about first, as for a batch.
  const [plan, setPlan] = useState<DownloadPlan | null>(null);
  const planning = useMutation({
    mutationFn: planDownloads,
    onSuccess: (p) => {
      if (p.items.some((i) => !i.coming)) setPlan(p);
      else run.mutate(p.items.map(({ kind, name }) => ({ kind, name })));
    },
  });
  const press = () => {
    run.reset();
    if (awaited && checkpoint) planning.mutate([{ kind: "checkpoint", name: checkpoint }]);
    else run.mutate([]);
  };
  const starting = run.isPending || planning.isPending;
  const failure = run.error instanceof RejectedError ? null : (run.error ?? planning.error);
  const t = gen.test;
  const state = testState(gen);
  const running = state === "running";
  const waiting = state === "waiting";
  const failed = state === "failed";
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="text-sm text-neutral-100">Test run</div>
        <Tooltip content={disabled ? "Waiting for connection" : undefined} bubble>
          <Button
            size="sm"
            variant="primary"
            onClick={press}
            disabled={disabled || !canRunTest(state) || starting}
          >
            {(running || starting) && <Loader2 size={14} className="animate-spin" />}
            {running ? "Running" : waiting || failed ? "Run again" : "Test run"}
          </Button>
        </Tooltip>
      </div>
      {failed && t?.error && (
        <div className="mt-2 font-mono text-xs text-red-300">
          {t.error.class_type} {t.error.node && `node ${t.error.node}`}: {t.error.message}
        </div>
      )}
      {failed && !t?.error && t?.state !== "done" && <div className="mt-2 text-xs text-red-300">{t?.state === "lost" ? "Lost" : "Cancelled"}</div>}
      {failed && t?.state === "done" && <div className="mt-2 text-xs text-red-300">Returned 0 images</div>}
      {waiting && <div className="mt-2 text-xs text-muted">Waiting for the library scan</div>}
      {failure && !plan && <div className="mt-2 text-xs text-red-300">{failure.message}</div>}
      {errors && (
        <div className="mt-3">
          <RejectedBox errors={errors} onRefresh={() => refreshModels()} onDismiss={() => setErrors(null)} refreshing={false} />
        </div>
      )}
      {plan && <DownloadDialog plan={plan} queue="Run the test" busy={run.isPending} error={failure?.message ?? null} onConfirm={run.mutate} onClose={() => setPlan(null)} />}
    </Card>
  );
}

type RunButtonProps = {
  /** Why Queue can't run yet (blockedReason), said on the button itself. */
  blocked: string | null;
  ready: boolean;
  connected: boolean;
  pending: boolean;
  justQueued: boolean;
  onQueue: () => void;
  estimate: NewEstimate | undefined;
  /** Bytes of models to download before its images; null for none. */
  download: number | null;
  count: number;
  countMode: CountMode;
};

export function RunButton({ blocked, ready, connected, pending, justQueued, onQueue, estimate, download, count, countMode, small }: RunButtonProps & {
  /** In the page's header, not across its column. */
  small?: boolean;
}) {
  const size = small ? "h-9 whitespace-nowrap" : "w-full h-11 text-[15px]";
  const canQueue = !blocked && !pending;
  return blocked ? (
    <Tooltip
      content={!ready && connected ? "Use Test run above: one image proves the checkpoint and the output folder" : undefined}
      className={cn("flex", !small && "w-full")}
    >
      <Button className={size} disabled>
        {blocked === "Run the test first" ? <FlaskConical size={16} /> : <Lock size={16} />}
        {blocked}
      </Button>
    </Tooltip>
  ) : (
    <Tooltip content={download == null ? queueTitle(estimate) : undefined} bubble className={cn("flex", !small && "w-full")}>
      <Button
        variant="primary"
        className={size}
        disabled={!canQueue}
        onClick={onQueue}
      >
        {pending ? (
          <Loader2 size={16} className="animate-spin" />
        ) : justQueued ? (
          <Check size={16} />
        ) : (
          <Wand2 size={16} />
        )}
        {justQueued && !pending ? (
          "Queued"
        ) : (
          <>
            Queue {countText(count, countMode)}
            {download != null && <span className="font-normal tabular-nums opacity-70">after a {download ? `${formatBytes(download)} ` : ""}download</span>}
            {download == null && estimate?.seconds != null && <span className="font-normal tabular-nums opacity-70">~{etaShort(estimate.seconds)}</span>}
          </>
        )}
      </Button>
    </Tooltip>
  );
}

/** The height pinned over the page's foot, as `--run-bar`, for what floats
 * above it. Which part is pinned is the width's and `writing`'s say. */
function usePinnedHeight(on: boolean, writing: boolean) {
  const card = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!on) return;
    const parts = [card.current, button.current].filter((el) => el !== null);
    const page = document.documentElement.style;
    const read = () => {
      const pinned = parts.filter((el) => getComputedStyle(el).position === "sticky");
      page.setProperty("--run-bar", `${pinned.reduce((sum, el) => sum + el.offsetHeight, 0)}px`);
    };
    read();
    const seen = new ResizeObserver(read);
    for (const el of parts) seen.observe(el);
    return () => {
      seen.disconnect();
      page.removeProperty("--run-bar");
    };
  }, [on, writing]);
  return { card, button };
}

/** The settings and the Queue button: a card under the sheet, or a column at
 * its side (`column`). The card is pinned under the sheet from xl; narrower it
 * would hide most of the sheet, so only the button is. */
export function RunBar({
  gen,
  bar,
  form,
  setForm,
  models,
  flagged,
  awaited,
  setupLink,
  countMode,
  defaultPerRequest,
  lastSeed,
  autoName,
  rejected,
  onRefresh,
  refreshing,
  onDismissRejected,
  writing,
  run,
  place = "card",
  buttonRef,
  workflow,
}: {
  /** The workflow's picker: what every setting here goes by, so it leads. */
  workflow: React.ReactNode;
  gen: Generator | undefined;
  bar: RunBarSlots;
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  models: ComfyModels | undefined;
  flagged: { checkpoint: boolean; sampling: boolean };
  /** The checkpoint is one to download first. */
  awaited: boolean;
  setupLink: { text: string; to: string } | undefined;
  countMode: CountMode;
  defaultPerRequest: number;
  /** The seed of the last image made here. */
  lastSeed: number | null;
  autoName: string;
  rejected: NodeError[] | null;
  onRefresh: () => void;
  refreshing: boolean;
  onDismissRejected: () => void;
  /** Writing in the form: the phone's pinned button lets go. */
  writing: boolean;
  /** The Queue button's state; the rest it reads from the form. */
  run: Omit<RunButtonProps, "count" | "countMode">;
  /** A card under the sheet, a column at its side, or the foot of the column
   * before the prompt. */
  place?: "card" | "column" | "foot";
  /** The column's Queue button: it scrolls away with the settings. */
  buttonRef?: React.Ref<HTMLDivElement>;
}) {
  const side = place === "column" ? "down" : "up";
  // In a column of its own it lies over nothing beside it.
  const pinned = usePinnedHeight(place === "card", writing);
  const set = <K extends keyof GenerateForm>(k: K, v: GenerateForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const { ready, connected } = run;
  const pickCheckpoint = usePickCheckpoint(gen, setForm);
  const { sampling } = useModelBook(gen, form.checkpoint);
  const nameOf = useModelName();
  const hasSampling = bar.sampling;
  const ownBatchSize = bar.batchSize;
  const queueButton = <RunButton {...run} count={form.count} countMode={countMode} />;
  const start = form.start ?? null;
  const setStart: React.ComponentProps<typeof StartImageField>["onChange"] = (start, size) => setForm((f) => ({ ...f, start, ...(bar.size ? size : {}) }));
  // A row only once there is one to show, or one is missing: pinned under the
  // sheet, every row here hides some of it.
  const startRow = !!gen?.starts && (!!start || gen.starts === "needs");
  const runButton = gen?.starts && !startRow ? (
    <div className="flex gap-2">
      <StartImageField small value={null} onChange={setStart} />
      <div className="min-w-0 flex-1">{queueButton}</div>
    </div>
  ) : queueButton;
  const settings = (
    <div className="run-settings space-y-3" role="group" aria-label="Run settings">
    {startRow && <StartImageField value={start} needed={gen?.starts === "needs"} onChange={setStart} />}
    <div
      className={place === "column" ? cn("run-settings-column", hasSampling && "run-settings-paired") : cn("run-settings-grid", hasSampling && (place === "foot" ? "run-settings-two" : "run-settings-led"))}
      style={{
        "--columns": !ownBatchSize ? "repeat(3, minmax(0,1fr))" : "repeat(4, minmax(0,1fr))",
        "--row": hasSampling
          ? "minmax(0,1.5fr) minmax(0,1.2fr) minmax(0,0.7fr) minmax(0,1.6fr) auto minmax(0,0.9fr)"
          : "minmax(0,1.2fr) minmax(0,0.8fr) minmax(0,1.6fr) auto minmax(0,0.9fr)",
      } as CSSProperties}
    >
      {bar.checkpoint ? (
        <CheckpointPicker
          before={workflow}
          value={form.checkpoint}
          options={models?.checkpoints}
          onChange={pickCheckpoint}
          bases={gen?.bases}
          prompt={form.prompt}
          workflow={form.workflow}
          side={side}
          invalid={flagged.checkpoint ? "Not in ComfyUI's checkpoint list" : null}
        />
      ) : (
        <FixedValue
          before={workflow}
          label="Checkpoint"
          value={gen?.fixed.checkpoint ? nameOf("checkpoint", gen.fixed.checkpoint) : null}
          why={`${gen?.name ?? "This workflow"} loads its checkpoint itself. To choose one here, map its checkpoint in the workflow's setup.`}
          fix={setupLink}
        />
      )}
      {gen && hasSampling && (
        <SamplingControl
          value={form.sampling}
          defaults={gen.sampling}
          start={sampling}
          samplers={models?.samplers ?? NO_STRINGS}
          schedulers={models?.schedulers ?? NO_STRINGS}
          onChange={(v) => set("sampling", v)}
          side={side}
          invalid={flagged.sampling ? "ComfyUI refused these sampler settings" : null}
        />
      )}
      {bar.size ? (
        <SizePicker side={side} value={{ width: form.width, height: form.height }} onChange={(sz) => setForm((f) => ({ ...f, ...sz }))} />
      ) : (
        <FixedValue
          label="Size"
          value={gen?.fixed.size?.replace("x", "×")}
          why={`${gen?.name ?? "This workflow"} sets its own image size. To choose it here, map its width and height in the workflow's setup.`}
          fix={setupLink}
        />
      )}
      <SeedControl last={lastSeed} value={form.seed} onChange={(v) => set("seed", v)} />
      <CountStepper
        value={form.count}
        onChange={(v) => set("count", v)}
        mode={countMode}
        className={ownBatchSize ? "run-settings-count" : undefined}
        tight={place !== "card"}
        batchSize={
          ownBatchSize ? { value: form.perRequest, default: defaultPerRequest, onChange: (n) => set("perRequest", n) } : null
        }
      />
      <BatchName auto={autoName} custom={form.name} onChange={(v) => set("name", v)} />
    </div>
    </div>
  );
  const testRun = gen && !ready && (
    <TestRunCard gen={gen} checkpoint={bar.checkpoint ? form.checkpoint : null} awaited={awaited} disabled={!connected} />
  );
  const refused = rejected && (
    <RejectedBox errors={rejected} onRefresh={onRefresh} onDismiss={onDismissRejected} refreshing={refreshing} />
  );
  if (place === "foot") {
    return (
      <>
        {/* The room the fade takes at the end of the column, over no part of it. */}
        <div className="min-h-6 flex-1" />
        <div className="sticky bottom-0 z-[5] space-y-3 rounded-bl-2xl border-t border-line-strong bg-surface p-4 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-[calc(100%+1px)] before:h-6 before:bg-gradient-to-t before:from-surface before:to-transparent">
          {testRun}
          {settings}
          {refused}
          {runButton}
        </div>
      </>
    );
  }
  if (place === "column") {
    return (
      // Over the output beside it: a field's panel can be wider than this.
      <div className="relative z-[5] space-y-3 p-3.5">
        {testRun}
        {settings}
        {refused}
        <div ref={buttonRef}>{runButton}</div>
      </div>
    );
  }
  return (
    <>
      {/* Solid up to the card's top edge: the layers scroll under it unseen. */}
      <div ref={pinned.card} className="xl:sticky bottom-0 z-[5] -mx-2 bg-gradient-to-t from-canvas from-[calc(100%-0.75rem)] to-transparent px-2 pb-4 pt-3">
        <Card className="space-y-3 p-4 shadow-panel">
          {testRun}
          {settings}
          {refused}
          <div className="hidden xl:block">{runButton}</div>
        </Card>
      </div>
      <div ref={pinned.button} className={cn("xl:hidden -mx-2 px-2 pb-3 pt-4", !writing && "sticky bottom-0 z-[5] bg-gradient-to-t from-canvas from-60% to-transparent")}>
        {runButton}
      </div>
    </>
  );
}
