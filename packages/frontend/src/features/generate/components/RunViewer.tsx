import { useModelName } from "@/features/civitai/hooks/useModelName";
import type { NameOf } from "@/features/metadata/lib/modelNames";
import { GitBranch, Star } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { SETTING, stepText as triedText, valueText, viewable, type Run, type RunActions, type RunStep } from "../lib/runs";
import { useAttachmentUrl } from "./ConversationAttachment";
import { ImageFrame, type FrameImage } from "./ImageFrame";
import { Segments } from "./Segments";
import { Traits, VERDICTS } from "./RunTiles";

/** What a step changed, as the larger view says it: a setting named. */
function stepText(step: RunStep, nameOf: NameOf): string {
  if (step.data.setting) return `${SETTING[step.data.setting]} ${valueText(step.data.value, nameOf)}`;
  return triedText(step, nameOf);
}

const READ = { closer: "closer", same: "about the same", worse: "worse", unsure: "couldn't tell" };

/** Whose word there is on a step, and what the model saw. */
export function Reading({ step }: { step: RunStep }) {
  const r = step.reading;
  if (!r) return null;
  const said = r.by === "user" ? `You said ${READ[r.verdict]}` : r.verdict === "unsure" ? "The model couldn't tell" : `The model says ${READ[r.verdict]}`;
  return (
    <p className="max-h-24 overflow-y-auto text-xs leading-relaxed text-muted">
      <span className="text-neutral-200">{said}.</span>{r.remark && ` ${r.remark}`}
    </p>
  );
}

const NONE = { library: "" };

/** What a run is to match, its first image, as the larger view takes it. */
function useReference(run: Run): FrameImage | undefined {
  const first = run.references[0];
  const { url, gone } = useAttachmentUrl(run.thread ?? "", first ?? NONE, false);
  if (!first) return undefined;
  if ("library" in first) return { id: first.library, text: "Reference", known: url ?? undefined };
  return url || gone ? { id: first.picture, text: "Reference", src: url ?? "" } : undefined;
}

/** One of a run's images, larger: its change, what the model saw, and what
 * can be done with it. The arrows go through the run. */
export function RunViewer({ run, step, best, label, actions, show, onClose, more }: {
  run: Run;
  step: RunStep & { image_id: string };
  /** The best so far, when there is another to compare with. */
  best?: RunStep;
  label: (s: RunStep) => string;
  actions: RunActions;
  show: (n: number) => void;
  onClose: () => void;
  /** The conversation's own controls for the image. */
  more?: ReactNode;
}) {
  const [beside, setBeside] = useState<"best" | "reference">();
  const reference = useReference(run);
  const nameOf = useModelName();
  const touch = useMediaQuery(TOUCH);
  const seen = run.steps.filter(viewable);
  const at = seen.findIndex(s => s.n === step.n);
  const go = (d: number) => seen[at + d] && (() => show(seen[at + d].n));
  const image = (s: RunStep & { image_id: string }): FrameImage => ({ id: s.image_id, text: label(s), known: s.thumb_url ?? undefined });
  const isBest = run.best != null && run.best === step.n;
  const other = viewable(best) && best.n !== step.n ? best : undefined;
  // The newest step's reading can be put right while the run stands still.
  const newest = run.steps.filter(s => !s.baseline && ["done", "hidden", "missing"].includes(s.state)).pop();
  const judged = run.kind === "experiment" && (run.asking ? run.asking.step === step.n
    : newest?.n === step.n && (run.state === "waiting" || run.state === "paused") && (step.data.against ?? run.best) !== step.n);
  const size = touch ? "h-11" : "";
  const pair = beside === "reference" ? reference : beside === "best" && other ? image(other) : undefined;
  const flip = (to: "best" | "reference") => () => setBeside(b => b === to ? undefined : to);
  return (
    <ImageFrame key={pair ? beside : "one"} label={`${label(step)}, larger`} onClose={onClose}
      images={pair ? [pair, image(step)] : [image(step)]} start={1}
      step={{ previous: go(-1), next: go(1) }}>
      <p className="text-sm text-neutral-100 [overflow-wrap:anywhere]">{stepText(step, nameOf)}</p>
      {step.checks.length ? <Traits run={run} step={step} shows /> : <Reading step={step} />}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {judged && <Segments label="Closer to the goal?" options={VERDICTS} pick={v => { if (!actions.busy) void actions.verdict(step.n, v); }}
          value={step.reading && step.reading.verdict !== "unsure" ? step.reading.verdict : undefined} />}
        {run.kind === "experiment" && (isBest
          ? <span className={cn("inline-flex h-8 items-center gap-1.5 text-xs text-brand-200", size)}><Star size={13} fill="currentColor" />Best</span>
          : run.state !== "stopping" && <Button size="sm" className={size} onClick={() => void actions.best(step.n)}><Star size={13} />Make this the best</Button>)}
        {reference && <Button size="sm" variant="ghost" className={size} aria-pressed={beside === "reference"} active={beside === "reference"} onClick={flip("reference")}>Compare with reference</Button>}
        {other && <Button size="sm" variant="ghost" className={size} aria-pressed={beside === "best"} active={beside === "best"} onClick={flip("best")}>Compare with best</Button>}
        {more}
      </div>
      {actions.error && <p role="alert" className="text-xs text-red-300">{actions.error}</p>}
    </ImageFrame>
  );
}

/** Continue from an image, as the conversation's outputs have it. */
export function ContinueButton({ baseline, run }: { baseline: boolean; run?: () => void }) {
  const touch = useMediaQuery(TOUCH);
  if (baseline) return <span className={cn("inline-flex h-8 items-center gap-1 text-xs text-brand-300", touch && "h-11")}><GitBranch size={12} />Continuing from this</span>;
  return run ? <Button size="sm" variant="ghost" className={touch ? "h-11" : ""} onClick={run}><GitBranch size={13} />Continue from this</Button> : null;
}
