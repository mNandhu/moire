import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Maximize2, Pause, Play, Square, X } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { clockText, durationWords } from "@/lib/format";
import { Button } from "@/components/ui/Button";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { focusables } from "@/hooks/useModalKeys";
import { stemOf } from "@/features/metadata/lib/modelNames";
import {
  experimentTiles, limitText, pendingStep, picked, runLine, runShape, SETTING, settingWord, stepChange, stepText, sweepSections, useRunActions, valueText, viewable,
  type Run, type RunActions, type RunStep, type Section, type Setting, type SettingValue, type Shape,
} from "../lib/runs";
import { useRunInView } from "../lib/runInView";
import { AttachedImage } from "./ConversationAttachment";
import { ImageFrame } from "./ImageFrame";
import { Caption, HeldTile, PickCaption, StepImage, TileGrid, Traits, VerdictAsk } from "./RunTiles";
import { Reading, RunViewer } from "./RunViewer";
import { IconButton, TOUCH } from "./Segments";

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

const imagesText = (n: number) => `${n} image${n === 1 ? "" : "s"}`;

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
  const { card, onFocus } = useKeepFocus();
  useRunInView(id, card);
  const touch = useMediaQuery(TOUCH);
  const [view, setView] = useState<number | "asked" | "ends">();
  const { ratio, shape } = runShape(run);
  const experiment = run.kind === "experiment";
  const checkpoint = run.checkpoint;
  const title = experiment ? run.goal : `Calibration${checkpoint ? `, ${stemOf(checkpoint)}` : ""}`;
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
  const tiles = experimentTiles(run).filter(t => t.kind !== "asked");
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
      <header className="sticky top-0 z-10 rounded-t-xl bg-surface px-3 pb-1 pt-2.5">
        <div className="[@container_(min-width:28rem)]:flex items-center gap-3">
        <h3 className="min-w-0 flex-1 truncate font-medium leading-5 text-neutral-100">{title}</h3>
        <div className={cn("-mr-2 flex flex-wrap items-center gap-x-1 text-xs [@container_(max-width:21.9rem)]:[&_button[data-act]_svg]:hidden", touch ? "min-h-11 [&_button[aria-haspopup=menu]]:h-11" : "min-h-8")}>
          {live ? <Tooltip bubble content={`Up to ${imagesText(run.images.cap)}, ${limitText(run.seconds.cap)}`}>
            <span className="whitespace-nowrap tabular-nums text-muted">{made} of {run.images.cap} · {clockText(run.seconds.used)}</span>
          </Tooltip> : <p className="tabular-nums text-muted">
            {experiment && (candidate ? `Best ${name(candidate)} · ` : start ? "Start is best · " : "")}
            {imagesText(made)}{failed > 0 && ` · ${failed} failed`} · {durationWords(run.seconds.used)}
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
          <p className="text-neutral-100 [overflow-wrap:anywhere]">{end.changes.map(stepChange).join(", ") || stepText(candidate)}</p>
          <div className="flex flex-wrap gap-2">
            {takeStep && <Button size="sm" variant="primary" disabled={ready && !ready(candidate.image_id)} className={small} onClick={() => takeStep(candidate)}>Use recipe</Button>}
            {continueFrom && <Button size="sm" disabled={ready && !ready(candidate.image_id)} className={small} onClick={() => continueFrom(candidate)}>Continue from this</Button>}
            {viewable(start) && <Button size="sm" className={small} onClick={() => setView("ends")}>Compare with start</Button>}
          </div>
        </div>}
        {run.references.length > 0 && <div className="flex items-start gap-3">
          <div className="flex shrink-0 gap-1.5">
            {run.references.map((r, i) => <AttachedImage key={i} thread={run.thread ?? ""} attachment={r} mine={false} alt="Reference"
              className={run.references.length > 1 ? "h-14 max-w-20" : "h-20 max-w-32"} />)}
          </div>
          {run.traits.length > 0 && <div className="min-w-0 flex-1"><Traits run={run} step={step(run.best)} change={live && run.state !== "stopping" ? t => void actions.traits(t) : undefined} /></div>}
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
          <p className="text-sm text-neutral-100">{end?.changes.map(stepChange).join(", ") || stepText(candidate)}</p>
        </ImageFrame>
      )}
    </section>
  );
}

const secondsText = (s: RunStep) => s.seconds == null ? null : `${s.seconds < 10 ? Math.round(s.seconds * 10) / 10 : Math.round(s.seconds)} s`;

function Sweep({ run, actions, shape, ratio, dense, open, tagOf }: {
  run: Run; actions: RunActions; shape: Shape; ratio: number; dense?: boolean;
  open: (s?: RunStep) => () => void; tagOf: (s?: RunStep) => string | undefined;
}) {
  const ask = run.pick;
  const [chosen, setChosen] = useState<{ stage: number; n: number }>();
  const choices = new Set(ask?.steps.map(s => s.n));
  const n = ask && chosen?.stage === ask.stage && choices.has(chosen.n) && run.steps.some(s => s.n === chosen.n && viewable(s))
    ? chosen.n : undefined;
  const touch = useMediaQuery(TOUCH);
  const choose = (setting: Setting) => `Choose ${setting === "steps" ? "steps" : `a ${settingWord(setting)}`}`;
  const under = (s: Section) => {
    const picking = !!ask && s.stages.includes(ask.stage);
    const firstCan = s.tiles.find(t => viewable(t.step) && choices.has(t.step.n))?.step?.n;
    const grid = (
      <TileGrid shape={shape} dense={dense} label={SETTING[s.setting]}>
        {s.tiles.map(t => {
          const took = t.step && secondsText(t.step);
          const end = took && (t.step!.loading ? <Tooltip bubble content="With the checkpoint's loading"><span>{took}</span></Tooltip> : took);
          const words = <>{t.caption}{t.now && <span className="ml-1.5 text-faint">now</span>}</>;
          const offered = picking && viewable(t.step) && choices.has(t.step.n);
          const pick = () => { if (offered) setChosen({ stage: ask.stage, n: t.step!.n }); };
          const on = !!t.step && (picking ? n === t.step.n : s.pick === t.step.n);
          return (
            <li key={t.key} className="min-w-0">
              <div className="relative">
                <StepImage step={t.step} tile={t} ratio={ratio} best={on} tag={tagOf(t.step)} name={`${SETTING[s.setting]} ${t.caption}`}
                  buttonLabel={offered ? `Choose ${SETTING[s.setting]} ${t.caption}` : undefined} open={offered ? pick : open(t.step)} />
                {offered && <div className="absolute right-1 top-1 rounded-lg bg-canvas/85">
                  <IconButton icon={Maximize2} name={`Open ${SETTING[s.setting]} ${t.caption} larger`} onClick={open(t.step)} />
                </div>}
              </div>
              {offered
                ? <PickCaption on={on} tabbable={n == null ? t.step?.n === firstCan : on} end={end} pick={pick}>{words}</PickCaption>
                : <div className="pb-0.5"><Caption end={end}>{words}</Caption></div>}
            </li>
          );
        })}
      </TileGrid>
    );
    return picking
      ? <div data-asks role="radiogroup" aria-label={choose(s.setting)} className="space-y-2">
          {grid}
        </div>
      : <div className="space-y-2"><p className="text-xs text-muted">{SETTING[s.setting]}</p>{grid}</div>;
  };
  const ready = !!ask && n != null;
  const say = (then: "next" | "closer" | "finish") => () => { if (ready && !actions.busy) void actions.pick(ask.stage, n, then); };
  const closer = ask && n != null && !!ask.closer[String(n)]?.length;
  const value = ask?.steps.find(x => x.n === n)?.value;
  const button = (text: string, then: "next" | "closer" | "finish", primary: boolean) => {
    const b = <Button size="sm" variant={primary ? "primary" : "secondary"} aria-disabled={!ready || undefined}
      className={cn(touch && "h-11", !ready && "opacity-50")} onClick={say(then)}>{text}</Button>;
    return <Tooltip key={then} bubble content={ready ? undefined : "Pick one first"}>{b}</Tooltip>;
  };
  return <>
    {sweepSections(run).map(s => <div key={s.setting}>{under(s)}</div>)}
    {ask && <div className="sticky bottom-0 z-[1] flex flex-wrap items-center gap-2 rounded-lg bg-surface py-1">
      <p className="mr-auto text-xs text-amber-300">{choose(run.stages[ask.stage].setting)}</p>
      {ask.next && button(`Choose ${settingWord(ask.next)}`, "next", true)}
      {closer && button(`Closer to ${valueText(value)}`, "closer", false)}
      {button(run.state === "ended" ? "Save" : "Finish", "finish", !ask.next)}
    </div>}
  </>;
}

/** What a calibration came to, and Use. */
function PickedRow({ values, use, unavailable }: { values: Picked; use?: (v: Picked) => void; unavailable?: boolean }) {
  const touch = useMediaQuery(TOUCH);
  if (!values.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3">
      <p className="min-w-0 text-neutral-100 [overflow-wrap:anywhere]">{values.map(v => `${SETTING[v.setting]} ${valueText(v.value)}`).join(", ")}</p>
      {use && <Tooltip content={unavailable ? "This workflow is no longer available" : undefined}><Button size="sm" variant="primary" aria-disabled={unavailable || undefined} className={touch ? "h-11" : ""} onClick={() => { if (!unavailable) use(values); }}>Use</Button></Tooltip>}
    </div>
  );
}
