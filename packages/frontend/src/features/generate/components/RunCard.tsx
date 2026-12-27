import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Pause, Play, Square, X } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { clockText, durationWords, plural } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useLocalPref } from "@/hooks/useLocalPref";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { focusables } from "@/hooks/useModalKeys";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import {
  experimentTiles, hiddenTiles, limitText, openSection, pendingStep, picked, runLine, runShape, secondsText, SETTING, stepChange, stepText, sweepSections, useRunActions, valueText, viewable,
  type Run, type RunActions, type RunStep, type Setting, type SettingValue, type Shape,
} from "../lib/runs";
import { useRunInView } from "../lib/runInView";
import { CalibrationPicker, HIDE_KEY, pickText } from "./CalibrationPicker";
import { AttachedImage } from "./ConversationAttachment";
import { ImageFrame } from "./ImageFrame";
import { Caption, HeldTile, StepImage, TileGrid, Traits, VerdictAsk } from "./RunTiles";
import { Reading, RunViewer } from "./RunViewer";
import { IconButton } from "./Segments";

export type Picked = { setting: Setting; value: SettingValue }[];

export type RunCardProps = {
  id: string;
  run?: Run;
  /** The server has it no more. */
  gone?: boolean;
  flash?: boolean;
  /** A side column: small images longer. */
  dense?: boolean;
  /** "#N" of one of its images, when the place it is in numbers them. */
  label?: (image: string) => string | undefined;
  nextImage?: number;
  /** What the place it is in can do with one of its images. */
  more?: (step: RunStep & { image_id: string }, close: () => void) => ReactNode;
  /** Fill the draft with a step's recipe; build from it. */
  takeStep?: (step: RunStep & { image_id: string }) => void;
  continueFrom?: (step: RunStep & { image_id: string }) => void;
  /** Whether the recipe of one of its images is here yet: until then the
   * two above are off. */
  ready?: (image: string) => boolean;
  /** Fill the draft with what a calibration picked. */
  takePicked?: (values: Picked, checkpoint: string | null, workflow: string) => void;
  canUseWorkflow?: (id: string) => boolean;
  /** Told of the image opened. */
  opened?: (step: RunStep & { image_id: string }) => void;
  /** Take the card away (never the run). */
  close?: () => void;
};

const ASKS = "[data-asks]";

/** Focus stays in the card when the control that had it goes: on what is
 * asked next, else on the card. */
function useKeepFocus() {
  const card = useRef<HTMLElement>(null);
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!last.current || last.current.isConnected) return;
    last.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const asks = card.current?.querySelector<HTMLElement>(ASKS) ?? null;
    const to = focusables(asks).find(el => el.matches("button")) ?? card.current;
    to?.focus({ preventScroll: true });
  });
  return { card, onFocus: (e: React.FocusEvent) => { last.current = e.target as HTMLElement; } };
}


/** A run: what it is for, how far it is, its images in the order made, and
 * what it asks. The same for an experiment and a calibration. */
export function RunCard(props: RunCardProps) {
  const { id, run, gone, flash, close } = props;
  const shell = cn("scroll-my-4 rounded-xl border border-line bg-surface text-sm outline-none transition-shadow duration-500 [container-type:inline-size]", flash && "ring-2 ring-brand-400/70");
  if (!run) return (
    <section id={`run-${id}`} aria-label="Run" className={cn(shell, "flex min-h-11 items-center justify-between gap-2 px-3 py-1.5")}>
      {gone ? <span className="text-xs text-muted">Run unavailable</span> : <Skeleton className="h-3 w-40" />}
      {gone && close && <IconButton name="Remove" icon={X} onClick={close} />}
    </section>
  );
  return <Live {...props} run={run} shell={shell} />;
}

function Live({ id, run, shell, dense, label, nextImage, more, takeStep, continueFrom, ready, takePicked, canUseWorkflow, opened, close }: RunCardProps & { run: Run; shell: string }) {
  const actions = useRunActions(id);
  const nameOf = useModelName();
  const { card, onFocus } = useKeepFocus();
  useRunInView(id, card);
  const touch = useMediaQuery(TOUCH);
  const [view, setView] = useState<number | "asked" | "ends">();
  const { ratio, shape } = runShape(run);
  const experiment = run.kind === "experiment";
  const checkpoint = run.checkpoint;
  const title = experiment ? run.goal : `Calibration${checkpoint ? `, ${nameOf("checkpoint", checkpoint)}` : ""}`;
  const line = run.asking ? null : runLine(run);
  const live = run.state !== "ended";
  const now = pendingStep(run)?.progress;
  const share = Math.min(1, (run.images.used - (now?.max && now.value != null ? 1 - now.value / now.max : 0)) / run.images.cap);
  const step = (n: number | null | undefined) => run.steps.find(s => s.n === n);
  // One image is no best of anything yet.
  const best = run.steps.filter(viewable).length > 1 ? step(run.best) : undefined;
  const name = (s: RunStep) => (s.image_id && label?.(s.image_id)) || (s.baseline ? "Start" : `Image ${s.n + 1}`);
  const tagOf = (s?: RunStep) => s?.image_id ? label?.(s.image_id) : undefined;
  const open = (s?: RunStep) => () => { if (viewable(s)) { opened?.(s); setView(s.n); } };
  const viewed = typeof view === "number" ? step(view) : undefined;
  const asked = step(run.asking?.step), against = step(run.asking?.against);
  const small = cn("px-2", touch && "h-11");
  const guard = (act: () => void) => () => { if (!actions.busy) act(); };
  const frame = (s: RunStep & { image_id: string }, text: string) => ({ id: s.image_id, text, known: s.thumb_url ?? undefined });
  const end = run.summary;
  const start = step(end?.baseline), candidate = step(end?.candidate);
  const shut = () => setView(undefined);
  const tiles = experimentTiles(run, nameOf).filter(t => t.kind !== "asked");
  const images = tiles.filter(t => viewable(t.step));
  const short = !live && images.length > 6;
  const [expanded, setExpanded] = useState(false);
  const lastImages = new Set(images.slice(-2).map(t => t.key));
  // What it made: an image it started from isn't (`images` 0).
  const made = run.steps.reduce((n, s) => ["made", "done", "hidden", "missing"].includes(s.state) ? n + s.images : n, 0);
  const failed = run.steps.filter(s => s.state === "failed").length;
  const question = asked && against ? `Is ${name(asked)} closer to your goal than ${name(against)}?` : "";

  return (
    <section ref={card} id={`run-${id}`} tabIndex={-1} onFocus={onFocus} aria-label={experiment ? "Experiment" : "Calibration"} className={shell}>
      {/* In Manual's one column the page scrolls, under a header of its own. */}
      <header className={cn("top-0 z-10 rounded-t-xl bg-surface px-3 pb-1 pt-2.5", dense ? "lg:sticky" : "sticky")}>
        <div className="[@container_(min-width:28rem)]:flex items-center gap-3">
        <h3 className="min-w-0 flex-1 truncate font-medium leading-5 text-neutral-100">{title}</h3>
        <div className={cn("-mr-2 flex flex-wrap items-center gap-x-1 text-xs [@container_(max-width:21.9rem)]:[&_button[data-act]_svg]:hidden", touch ? "min-h-11 [&_button[aria-haspopup=menu]]:h-11" : "min-h-8")}>
          {live ? <Tooltip bubble content={`Up to ${plural(run.images.cap, "image")}, ${limitText(run.seconds.cap)}`}>
            <span className="whitespace-nowrap tabular-nums text-muted">{made} of {run.images.cap} · {clockText(run.seconds.used)}</span>
          </Tooltip> : <p className="tabular-nums text-muted">
            {experiment && (candidate ? `Best ${name(candidate)} · ` : start ? "Start is best · " : "")}
            {plural(made, "image")}{failed > 0 && ` · ${failed} failed`} · {durationWords(run.seconds.used)}
          </p>}
          <span className="flex-1" />
          {experiment && live && run.state !== "stopping" && run.mode && (
            <DropdownMenu variant="link" portal label={run.mode === "auto" ? "Auto" : "Supervised"} aria-label={`Mode: ${run.mode === "auto" ? "Auto" : "Supervised"}`}
              items={(["supervised", "auto"] as const).map(m => ({
                label: m === "auto" ? "Auto" : "Supervised", hint: run.mode === m ? <Check size={14} className="text-brand-300" /> : undefined,
                onClick: () => { if (run.mode !== m) void actions.mode(m); },
              }))} />
          )}
          {run.state === "running" &&
            <Button size="sm" data-act variant="ghost" className={small} aria-busy={actions.pending === "pause" || undefined}
              aria-disabled={actions.busy || undefined} onClick={guard(() => void actions.pause())}><Pause size={13} />{actions.pending === "pause" ? "Pausing" : "Pause"}</Button>}
          {run.state === "paused" && <Button size="sm" data-act className={small} onClick={guard(() => void actions.resume())}><Play size={13} />Resume</Button>}
          {live && <Button size="sm" data-act variant="ghost" className={small} aria-busy={actions.pending === "stop" || run.state === "stopping" || undefined}
            aria-disabled={actions.busy || run.state === "stopping" || undefined} onClick={guard(() => { if (run.state !== "stopping") void actions.stop(); })}>
            <Square size={12} />{actions.pending === "stop" || run.state === "stopping" ? "Stopping" : "Stop"}</Button>}
          {!live && close && <IconButton name="Remove" icon={X} onClick={close} />}
        </div>
        </div>
      {live && <div role="progressbar" aria-label="Images used" aria-valuemin={0} aria-valuemax={run.images.cap} aria-valuenow={Math.min(run.images.used, run.images.cap)}
        className="mt-1 h-0.5 overflow-hidden rounded-full bg-line">
        <div className={cn("h-full rounded-full motion-safe:transition-[width] motion-safe:duration-500", live ? "bg-brand-400" : "bg-line-strong")} style={{ width: `${100 * Math.max(0, share)}%` }} />
      </div>}
      </header>
      <div className="flex flex-col gap-3 px-3 pb-3 pt-3">
        <div aria-live="polite" className="empty:hidden">
          {line && <p className={cn("text-xs [overflow-wrap:anywhere]", line.needs ? "text-amber-300" : "text-muted")}>{line.text}</p>}
        </div>
        {run.unstopped && <p className="text-xs text-amber-300">
          ComfyUI may still be making <Link className="underline" to={`/generations/${run.unstopped.batch_id}`}>batch {run.unstopped.batch_id}</Link>
        </p>}
        {actions.error && <p role="alert" className="text-xs text-red-300 [overflow-wrap:anywhere]">{actions.error}</p>}
        {end && viewable(candidate) && <div className="space-y-2">
          <p className="text-neutral-100 [overflow-wrap:anywhere]">{end.changes.map(c => stepChange(c, nameOf)).join(", ") || stepText(candidate, nameOf)}</p>
          <div className="flex flex-wrap gap-2">
            {takeStep && <Button size="sm" variant="primary" disabled={ready && !ready(candidate.image_id)} className={small} onClick={() => takeStep(candidate)}>Use recipe</Button>}
            {continueFrom && <Button size="sm" disabled={ready && !ready(candidate.image_id)} className={small} onClick={() => continueFrom(candidate)}>Continue from this</Button>}
            {viewable(start) && <Button size="sm" className={small} onClick={() => setView("ends")}>Compare with start</Button>}
          </div>
        </div>}
        {run.references.length > 0 && <div className="flex items-start gap-3">
          <div className="flex shrink-0 gap-1.5">
            {run.references.map((r, i) => <AttachedImage key={i} thread={run.thread ?? ""} attachment={r} gone={r.gone} mine={false} alt="Reference"
              className={run.references.length > 1 ? "h-14 max-w-20" : "h-20 max-w-32"} />)}
          </div>
          {run.traits.length > 0 && <div className="min-w-0 flex-1"><Traits run={run} step={step(run.best)} change={live && run.state !== "stopping" ? t => void actions.traits(t, run.traits) : undefined} /></div>}
        </div>}
        {experiment ? (
          <>
          <TileGrid shape={shape} dense={dense} label="Images">
            {tiles.map(t => {
              if (t.kind === "held" && run.held) {
                return <HeldTile key={t.key} held={run.held} step={step(run.held.n)} off={actions.busy}
                  approve={() => void actions.approve(run.held!.n)} skip={() => void actions.skip(run.held!.n)} />;
              }
              const isBest = !!best && t.step?.n === best.n;
              const isNew = !!asked && t.step?.n === asked.n;
              const hide = short && !expanded && t.step && !t.step.baseline && !isBest && !lastImages.has(t.key);
              return (
                <li key={t.key} className={cn("min-w-0", hide && "[@container_(max-width:26.9rem)]:hidden")}>
                  <StepImage step={t.step} tile={t} ratio={ratio} best={isBest} tag={tagOf(t.step)} name={t.step?.state === "queued" ? `#${nextImage ?? t.step.n + 1}` : t.step ? name(t.step) : ""} open={open(t.step)} />
                  <Caption end={isNew ? <span className="text-amber-200">New</span> : isBest && <span className="text-brand-200">Best</span>}>{t.caption}</Caption>
                </li>
              );
            })}
          </TileGrid>
          {short && !expanded && <Button size="sm" variant="ghost" className={cn("hidden self-start [@container_(max-width:26.9rem)]:inline-flex", touch && "h-11")} onClick={() => setExpanded(true)}>Show all {images.length} images</Button>}
          {asked && against && <div className="space-y-2">
            <VerdictAsk text={question} off={actions.busy || !viewable(asked)} give={v => void actions.verdict(asked.n, v)}
              compare={viewable(asked) && viewable(against) ? () => setView("asked") : undefined} />
          </div>}
          </>
        ) : <Sweep run={run} actions={actions} shape={shape} ratio={ratio} dense={dense} open={open} tagOf={tagOf} />}
        {!experiment && !live && <PickedRow values={picked(run)} unavailable={canUseWorkflow?.(run.generator._id) === false} use={takePicked && (v => takePicked(v, checkpoint, run.generator._id))} />}
      </div>
      {viewable(viewed) && <RunViewer run={run} step={viewed} best={best} label={name} actions={actions} onClose={shut}
        show={n => { const s = step(n); if (viewable(s)) opened?.(s); setView(n); }} more={more?.(viewed, shut)} />}
      {view === "asked" && viewable(asked) && viewable(against) && (
        <ImageFrame label="Best and new, larger" onClose={shut} start={1} images={[frame(against, "Best"), frame(asked, "New")]}>
          <Reading step={asked} />
          <VerdictAsk off={actions.busy} give={v => { void actions.verdict(asked.n, v); shut(); }} />
        </ImageFrame>
      )}
      {view === "ends" && viewable(start) && viewable(candidate) && (
        <ImageFrame label="Start and best, larger" onClose={shut} start={1} images={[frame(start, "Start"), frame(candidate, "Best")]}>
          <p className="text-sm text-neutral-100">{end?.changes.map(c => stepChange(c, nameOf)).join(", ") || stepText(candidate, nameOf)}</p>
        </ImageFrame>
      )}
    </section>
  );
}

function Sweep({ run, actions, shape, ratio, dense, open, tagOf }: {
  run: Run; actions: RunActions; shape: Shape; ratio: number; dense?: boolean;
  open: (s?: RunStep) => () => void; tagOf: (s?: RunStep) => string | undefined;
}) {
  const touch = useMediaQuery(TOUCH);
  const [salt] = useLocalPref(HIDE_KEY, "");
  const nameOf = useModelName();
  const [chosen, setChosen] = useState<{ section: number; n: number }>();
  // Open, and whether at one image (true) or all.
  const [picking, setPicking] = useState<{ one: boolean }>();
  const now = openSection(run, nameOf);
  const n = now && chosen?.section === now.stages[0] ? chosen.n : undefined;
  const choose = (n: number) => { if (now) setChosen({ section: now.stages[0], n }); };
  return <>
    {sweepSections(run, nameOf).map(s => {
      const current = s.setting === now?.setting && s.stages[0] === now.stages[0];
      const hidden = current && !!salt;
      return (
        <div key={s.setting} className="space-y-2">
          <p className="text-xs text-muted">{SETTING[s.setting]}</p>
          <TileGrid shape={shape} dense={dense} label={SETTING[s.setting]}>
            {(hidden ? hiddenTiles(s.tiles, salt) : s.tiles).map(t => {
              const took = !hidden && t.step && secondsText(t.step);
              const end = took && (t.step!.loading ? <Tooltip bubble content="With the checkpoint's loading"><span>{took}</span></Tooltip> : took);
              return (
                <li key={t.key} className="min-w-0">
                  <StepImage step={hidden && t.step?.error ? { ...t.step, error: "It failed" } : t.step} tile={t} ratio={ratio} best={!!t.step && (current ? n : s.pick) === t.step.n} tag={hidden ? undefined : tagOf(t.step)}
                    name={hidden ? `image ${t.caption}` : `${SETTING[s.setting]} ${t.caption}`}
                    open={current ? () => { choose(t.step!.n); setPicking({ one: true }); } : open(t.step)} />
                  <div className="pb-0.5"><Caption end={end}>{t.caption}{t.now && <span className="ml-1.5 text-faint">current</span>}</Caption></div>
                </li>
              );
            })}
          </TileGrid>
        </div>
      );
    })}
    {run.pick && now && <div data-asks className="sticky bottom-0 z-[1] flex flex-wrap items-center gap-2 rounded-lg bg-surface py-1">
      <p className="mr-auto text-xs text-amber-300">{pickText(now.setting)}</p>
      <Button size="sm" variant="primary" className={cn(touch && "h-11")} onClick={() => setPicking({ one: false })}>Select</Button>
    </div>}
    {picking && now && <CalibrationPicker run={run} section={now} ratio={ratio} actions={actions} chosen={n} choose={choose} one={picking.one} onClose={() => setPicking(undefined)} />}
  </>;
}

/** What a calibration came to, and Use. */
function PickedRow({ values, use, unavailable }: { values: Picked; use?: (v: Picked) => void; unavailable?: boolean }) {
  const touch = useMediaQuery(TOUCH);
  const nameOf = useModelName();
  if (!values.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3">
      <p className="min-w-0 text-neutral-100 [overflow-wrap:anywhere]">{values.map(v => `${SETTING[v.setting]} ${valueText(v.value, nameOf)}`).join(", ")}</p>
      {use && <Tooltip content={unavailable ? "This workflow is no longer available" : undefined}><Button size="sm" variant="primary" aria-disabled={unavailable || undefined} className={touch ? "h-11" : ""} onClick={() => { if (!unavailable) use(values); }}>Use</Button></Tooltip>}
    </div>
  );
}
