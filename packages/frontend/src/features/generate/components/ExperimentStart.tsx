import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { etaLabel } from "@/lib/format";
import { cn } from "@/lib/cn";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import type { QueueBody } from "../lib/generate";
import { planExperiment, RUN_IMAGES_MAX, RunActiveError, RUNS_KEY, useActiveRun, useStartRun, type Run, type RunMode, type StartBody } from "../lib/runs";
import { NumberStepper } from "./fields";
import { ActiveRun, Chip, LimitPicker, PanelRow } from "./RunParts";
import { TOUCH } from "./Segments";

export type ExperimentProps = {
  /** The draft as it would be queued. */
  body: () => QueueBody;
  /** The image the draft still is the recipe of. */
  from?: { id: string; label: string; thumb?: string };
  goal: string;
  /** Why it can't start, before the server is asked. */
  blocked?: string | null;
  /** Why the weights can't be changed. */
  weights?: string | null;
  /** What goes along: the thread, the brief's keep list, the locks. */
  given: Pick<StartBody, "thread" | "private" | "keep" | "locks" | "lock_negative">;
  /** The name of the conversation a run is in. */
  where: (thread: string | null) => string | undefined;
  started: (run: Run) => void;
};

/** An experiment's rows and its Start. Nothing is queued before that. */
export function ExperimentStart({ body: build, from, goal, blocked, weights, given, where, started, close }: ExperimentProps & { close: () => void }) {
  const [prompt, setPrompt] = useState(true);
  const [weigh, setWeigh] = useState(true);
  const [mode, setMode] = useState<RunMode>("supervised");
  const [images, setImages] = useState(8);
  const [limit, setLimit] = useState(600);
  const [error, setError] = useState("");
  const touch = useMediaQuery(TOUCH);
  const body = build();
  const plan = useQuery({
    queryKey: [...RUNS_KEY, "plan", "experiment", JSON.stringify(body), from?.id ?? "", !!given.lock_negative],
    queryFn: ({ signal }) => planExperiment(body, from?.id, given.lock_negative, signal),
    staleTime: 0, gcTime: 0, retry: false, placeholderData: keepPreviousData, enabled: !blocked,
  });
  const active = useActiveRun(true);
  const { start, pending } = useStartRun();
  const going = active.data && active.data.state !== "ended" ? active.data : null;
  const allowed = [...(prompt ? ["prompt"] : []), ...(weigh && !weights ? ["weights"] : [])];
  const why = going ? "One run at a time"
    : blocked ?? (!goal.trim() ? "Say what to go for in the message box" : !allowed.length ? "Choose what may change"
    : goal.trim().length > 1000 ? "Use up to 1,000 characters for the goal"
    : plan.error?.message ?? (!plan.data || plan.isPlaceholderData ? "Reading the workflow" : !plan.data.available ? plan.data.why : null));
  const seconds = plan.data?.seconds_per_image;
  // What it will be like, when it can start.
  const note = plan.data?.vision === "no_vision" ? "This model can't see images, so you judge each one"
    : plan.data?.vision === "no_sharing" ? "This model isn't allowed your images, so you judge each one" : undefined;
  async function go() {
    if (why || pending) return;
    setError("");
    try {
      const run = await start({ kind: "experiment", ...given, body, ...(from ? { image: from.id } : {}), goal: goal.trim(), mode, allowed, max_images: images, max_seconds: limit });
      if (run) { close(); started(run); }
    } catch (e) {
      // The one that is going is shown with the way to it.
      if (e instanceof RunActiveError) void active.refetch();
      else setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <div className="px-1.5 pb-1">
      <h3 className="py-1.5 text-sm font-medium text-neutral-100">Experiment</h3>
      <PanelRow name="From">
        {from ? <>
          {from.thumb && <img src={from.thumb} alt="" className="h-8 max-w-12 rounded object-cover" />}
          <span className="tabular-nums text-neutral-100">{from.label}</span>
        </> : <span className="text-neutral-100">Current draft</span>}
      </PanelRow>
      <PanelRow name="May change">
        <Chip on={prompt} toggle={() => setPrompt(v => !v)}>Prompt</Chip>
        <Tooltip content={weights ?? undefined}><Chip on={weigh && !weights} off={!!weights} toggle={() => setWeigh(v => !v)}>Tag weights</Chip></Tooltip>
      </PanelRow>
      <PanelRow name="Mode">
        <div role="radiogroup" aria-label="Mode" className={cn("flex overflow-hidden rounded-lg border border-line/70 bg-canvas/60", touch ? "h-10" : "h-7")}>
          {(["supervised", "auto"] as const).map((m, i) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} tabIndex={mode === m ? 0 : -1} onClick={() => setMode(m)}
              onKeyDown={e => {
                if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
                e.preventDefault();
                setMode(m === "auto" ? "supervised" : "auto");
                const el = e.currentTarget;
                ((el.nextElementSibling ?? el.previousElementSibling) as HTMLElement | null)?.focus();
              }}
              className={cn("px-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-400", i > 0 && "border-l border-line/60",
                mode === m ? "bg-brand-500/20 text-brand-100" : "text-muted hover:bg-line/60 hover:text-neutral-100")}>
              {m === "auto" ? "Auto" : "Supervised"}
            </button>
          ))}
        </div>
      </PanelRow>
      <PanelRow name="Images" end={seconds != null && etaLabel(seconds * images)}>
        <NumberStepper label="Images" hideLabel compact small value={images} onChange={setImages} step={1} min={1} max={RUN_IMAGES_MAX} />
      </PanelRow>
      <PanelRow name="Time limit"><LimitPicker value={limit} set={setLimit} side="up" /></PanelRow>
      {going && <div className="border-t border-line/60 py-2"><ActiveRun run={going} where={where(going.thread)} onClick={close} /></div>}
      {(error || plan.error || (plan.data && !plan.data.available)) &&
        <p role="alert" className="border-t border-line/60 py-2 text-red-300 [overflow-wrap:anywhere]">{error || plan.error?.message || plan.data?.why}</p>}
      <div className="flex justify-end pt-1.5">
        <Tooltip content={why ?? note} side="up">
          <Button size="sm" variant="primary" aria-disabled={!!why || pending || undefined} aria-busy={pending || undefined}
            className={cn(touch && "h-10", (!!why || pending) && "opacity-50")} onClick={() => void go()}>
            Run up to {images} image{images === 1 ? "" : "s"}
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}
