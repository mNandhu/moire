import { useModelName } from "@/features/civitai/hooks/useModelName";
import { useRef, useState } from "react";
import { ChevronDown, Equal, Plus, RotateCcw, TrendingDown, TrendingUp, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/Tooltip";
import { PHONE, TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { FACET_OPTIONS } from "@/features/llm/lib/memory";
import {
  aspectRows, caveatChips, countMarks, countText, diffChips, withAspect, withEffect, withPreference,
  type Chip, type CompareCard as Card, type Judgment, type Observation,
} from "../lib/compare";
import type { Effect, Side, Trial } from "../lib/trials";
import type { CardState } from "../hooks/useComparisons";
import { BranchBack } from "./BranchBack";
import { Popover } from "@/components/ui/Popover";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { Tag } from "./CompareImage";
import { ImageFrame } from "./ImageFrame";
import { IconButton, Segments, type Icon } from "./Segments";
import { Tilde } from "./Tilde";

/** What a compare card and its larger view show and do: both edit the
 * same judgment. */
export type CompareProps = {
  card: Card;
  state: CardState;
  /** "#N" of an image, when it has one. */
  label: (id: string) => string | undefined;
  /** Width over height of the images, from their recipe: boxes sized before
   * they load. */
  ratio: number;
  /** An image's thumbnail when the thread already has it. */
  thumb: (id: string) => string | undefined;
  /** The trial the pair is (the baseline beside one of its outputs, with
   * something changed), and the two seeds as far as known. */
  trial?: Trial;
  seeds?: { baseline?: number | null; output?: number | null };
  judge: (j: Judgment) => void;
  retry: () => void;
  close: () => void;
  /** Back to the baseline's recipe. */
  restore?: () => void;
  /** The observations this trial counts in, each trial by its labels. */
  observations?: Observation[];
  trialLabel?: (trial: string) => string | undefined;
  trialId?: string;
};

const EFFECTS: { value: Effect; label: string; icon: Icon; tone: string }[] = [
  { value: "better", label: "Better", icon: TrendingUp, tone: "bg-emerald-400/15 text-emerald-200" },
  { value: "unchanged", label: "Same", icon: Equal, tone: "bg-line text-neutral-100" },
  { value: "worse", label: "Worse", icon: TrendingDown, tone: "bg-amber-400/15 text-amber-200" },
  { value: "mixed", label: "Mixed", icon: Tilde, tone: "bg-sky-400/15 text-sky-200" },
];
const EFFECT_HOVER: Record<Effect, string> = {
  better: "hover:text-emerald-300", unchanged: "hover:text-neutral-100", worse: "hover:text-amber-300", mixed: "hover:text-sky-300",
};
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

const CHIP_TONE: Record<Chip["tone"], string> = {
  change: "border-line/70 text-neutral-200",
  user: "border-brand-500/40 text-brand-100",
  ok: "border-emerald-400/30 text-emerald-200",
  caveat: "border-amber-400/30 text-amber-200",
};

/** The most of a chip shown before it is cut (the whole in its tooltip). */
const CHIP_MAX = 36;

function ChipView({ chip }: { chip: Chip }) {
  const long = chip.text.length > CHIP_MAX;
  const body = (
    <span className={cn("inline-block h-6 max-w-[16rem] truncate rounded-md border bg-canvas/50 px-2 text-2xs leading-[1.375rem]", CHIP_TONE[chip.tone])}>
      {chip.text}
    </span>
  );
  const tip = [long && chip.text, chip.tone === "user" && "Your own edit"].filter(Boolean).join(" · ");
  return tip ? <Tooltip bubble={!long} content={tip}>{body}</Tooltip> : body;
}

/** The longest single change named inside its effect control. */
const LEAD_MAX = 20;

/** What the trial changed, whether that did what it meant to, and how far
 * the comparison can be trusted. The effect control starts with what it
 * rates: the one change itself, else how many the chips before it list. */
function ChangeRow({ trial, state, seeds, judge }: Pick<CompareProps, "seeds" | "state" | "judge"> & { trial: Trial }) {
  const [all, setAll] = useState(false);
  const nameOf = useModelName();
  const { chips, more } = diffChips(trial.diff, nameOf);
  const caveats = caveatChips({ evidence: state.comparison?.evidence, baselineSeed: seeds?.baseline, outputSeed: seeds?.output })
    .map((c, i) => <ChipView key={"r" + i} chip={c} />);
  const only = trial.diff.length === 1 && chips[0].text.length <= LEAD_MAX ? chips[0] : undefined;
  const rated = only?.text ?? (trial.diff.length === 1 ? "Change" : `${trial.diff.length} changes`);
  const lead = <span className="flex items-center gap-2 whitespace-nowrap px-2.5"><span className="text-muted">Effect</span>
    <span className={only?.tone === "user" ? "text-brand-100" : "text-neutral-200"}>{rated}</span></span>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5" aria-label="What changed" role="group">
      {!only && [...chips, ...(all ? more : [])].map((c, i) => <ChipView key={"c" + i} chip={c} />)}
      {more.length > 0 && !all && (
        <button type="button" onClick={() => setAll(true)} aria-label={`Show ${more.length} more changes`}
          className="relative inline-flex h-6 items-center rounded-md border border-line/70 px-2 text-2xs text-muted after:absolute after:-inset-2 hover:text-neutral-100">+{more.length}</button>
      )}
      {!only && caveats}
      <Segments label={`Effect of ${only ? only.text : trial.diff.length === 1 ? "the change" : `the ${rated}`}`} value={state.judgment.effect}
        lead={only?.tone === "user" ? <Tooltip bubble side="up" content="Your own edit">{lead}</Tooltip> : lead}
        pick={e => judge(withEffect(state.judgment, e))}
        options={EFFECTS.map(e => ({ value: e.value, name: e.label, icon: e.icon, tone: e.tone, hover: EFFECT_HOVER[e.value] }))} />
      {only && caveats}
    </div>
  );
}

/** First, Both, Neither, second, By aspect (`byAspect`: open or fold the
 * aspects; `expanded`, whether they are open here, `above` this row).
 * What is tinted is only ever the saved judgment. */
function PreferRow({ judgment, judge, a, b, byAspect, expanded, above, fill }: {
  judgment: Judgment; judge: CompareProps["judge"]; a: string; b: string;
  byAspect: () => void; expanded?: boolean; above?: boolean; fill?: boolean;
}) {
  return (
    <Segments label="Which you prefer" value={judgment.preference} fill={fill}
      lead={<span className="flex items-center whitespace-nowrap px-2.5 text-muted">Better</span>}
      pick={p => p === "split" ? byAspect() : judge(withPreference(judgment, p))}
      options={[
        { value: "first" as const, text: a, name: `Prefer ${a}` },
        { value: "both" as const, text: "Both", name: "Both" },
        { value: "neither" as const, text: "Neither", name: "Neither" },
        { value: "second" as const, text: b, name: `Prefer ${b}` },
        { value: "split" as const, name: "By aspect", expanded,
          text: <>By aspect{expanded != null && <ChevronDown size={12} className={cn("shrink-0 transition-transform", expanded !== !!above && "rotate-180")} />}</> },
      ]} />
  );
}

/** Each aspect to the first, even or the second, and a menu of more to add.
 * `stacked`: one a line, for a finger (the phone sheet). */
function AspectRows({ judgment, judge, a, b, stacked }: { judgment: Judgment; judge: CompareProps["judge"]; a: string; b: string; stacked?: boolean }) {
  const [added, setAdded] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const touch = useMediaQuery(TOUCH);
  const rows = aspectRows(judgment, added);
  const left = FACET_OPTIONS.filter(o => o.value && !rows.includes(o.value));
  return (
    <div role="group" aria-label="By aspect"
      className={stacked ? "grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5" : "flex flex-wrap items-center gap-x-5 gap-y-1.5"}>
      {rows.map(aspect => (
        <div key={aspect} className={stacked ? "contents" : "flex items-center gap-2"}>
          <span className="text-xs text-muted">{capital(aspect)}</span>
          <Segments label={capital(aspect)} value={judgment.aspects?.[aspect]} className={stacked ? undefined : "w-44"} fill
            pick={side => judge(withAspect(judgment, aspect, side))}
            options={[
              { value: "first" as Side, text: a, name: `${capital(aspect)}: ${a}` },
              { value: "both" as Side, text: "Even", name: `${capital(aspect)}: even` },
              { value: "second" as Side, text: b, name: `${capital(aspect)}: ${b}` },
            ]} />
        </div>
      ))}
      {left.length > 0 && (
        <div className={cn("flex", stacked && "col-span-2")}>
          <button ref={anchor} type="button" aria-expanded={adding} onClick={() => setAdding(v => !v)}
            className={cn("flex items-center gap-1 rounded-md px-1 text-xs text-muted hover:text-neutral-100", touch ? "h-10 pr-3" : "h-7")}>
            <Plus size={13} />Aspect
          </button>
          <Popover anchor={anchor} open={adding} onClose={() => setAdding(false)} label="Add an aspect" above className="grid min-w-32 p-1">
            {left.map(o => (
              <button key={o.value} type="button" aria-label={`Add ${o.label.toLowerCase()}`}
                onClick={e => {
                  setAdded(x => [...x, o.value]);
                  setAdding(false);
                  // From the keyboard: back to where it was opened.
                  if (!e.detail) anchor.current?.focus();
                }}
                className={cn("rounded-lg px-2.5 text-left text-neutral-200 hover:bg-line/60", touch ? "h-10" : "h-7")}>
                {o.label}
              </button>
            ))}
          </Popover>
        </div>
      )}
    </div>
  );
}

/** Send a judgment that didn't reach the server again. */
function Retry({ onClick }: { onClick: () => void }) {
  const touch = useMediaQuery(TOUCH);
  return (
    <Tooltip bubble content="Not saved">
      <button type="button" onClick={onClick}
        className={cn("inline-flex shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-amber-300 transition-colors hover:bg-amber-400/10", touch ? "h-10" : "h-7")}>
        <RotateCcw size={13} />Retry
      </button>
    </Tooltip>
  );
}

const EFFECT_ICON: Record<Effect, { icon: Icon; tone: string }> = {
  better: { icon: TrendingUp, tone: "text-emerald-300" }, worse: { icon: TrendingDown, tone: "text-amber-300" },
  unchanged: { icon: Equal, tone: "text-muted" }, mixed: { icon: Tilde, tone: "text-sky-300" },
};

/** The trials an observation rests on: those for it, against it and the
 * rest, from a chip with its count. Nothing before one is judged. */
function Evidence({ observations, trialLabel, trialId }: Pick<CompareProps, "observations" | "trialLabel" | "trialId">) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const touch = useMediaQuery(TOUCH);
  const o = observations?.[0];
  if (!o?.total) return null;
  const entries = [...o.supporting, ...o.conflicting, ...o.other];
  return (
    <>
      <button ref={anchor} type="button" aria-label={countText(o)} aria-expanded={open} onClick={() => setOpen(v => !v)}
        className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 text-2xs text-muted transition-colors hover:bg-line/60 hover:text-neutral-100 aria-expanded:bg-line/60", touch ? "h-10" : "h-7")}>
        {countMarks(o).map(m => {
          const { icon: Mark, tone } = EFFECT_ICON[m.effect];
          return <span key={m.effect} className="flex items-center gap-1 tabular-nums"><Mark size={13} className={tone} />{m.text}</span>;
        })}
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Trials behind this" className="w-64">
        <p className="px-1.5 pb-1 pt-0.5 text-neutral-100">{o.summary[0].toUpperCase() + o.summary.slice(1)}</p>
        <ul className="space-y-0.5">
          {entries.map(e => {
            const mark = e.effect ? EFFECT_ICON[e.effect] : undefined;
            const Mark = mark?.icon;
            return (
              <li key={e.trial} className={cn("flex min-w-0 items-start gap-2 rounded-lg px-1.5 py-1", e.trial === trialId && "bg-line/50")}>
                <span className={cn("mt-px shrink-0", mark?.tone ?? "text-faint")}>{Mark ? <Mark size={13} /> : <span className="block h-[13px] w-[13px]" />}</span>
                <span className="min-w-0">
                  <span className="tabular-nums text-neutral-200">{trialLabel?.(e.trial) ?? "Earlier trial"}</span>
                  {e.reasons.length > 0 && <span className="block text-faint [overflow-wrap:anywhere]">{e.reasons.join(", ")}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </Popover>
    </>
  );
}

/** One image of the card: equal boxes, the picked one ringed. */
function Thumb({ id, text, baseline, known, ratio, picked, open }: {
  id: string; text: string; baseline: boolean; known?: string; ratio: number; picked: boolean; open: () => void;
}) {
  return (
    <button type="button" aria-label={`Open ${text} larger`} onClick={open} style={{ aspectRatio: ratio }}
      className={cn("relative block w-full overflow-hidden rounded-lg bg-canvas ring-offset-2 ring-offset-surface transition-shadow",
        picked && "ring-2 ring-brand-400")}>
      <LibraryImage id={id} known={known} loading="lazy" className="object-contain" />
      <Tag text={text} baseline={baseline} className="absolute bottom-1.5 left-1.5" />
    </button>
  );
}

const pickedSide = (j: Judgment, side: "first" | "second") =>
  j.preference === side || j.preference === "both";

/** A compare card in the chat: the two images side by side, the change
 * and how far it can be trusted, which one the user prefers and, on a
 * trial, whether the change did what it meant to. A thumbnail opens the
 * larger view; so does By aspect. */
export function CompareCardView(props: CompareProps & { flash?: boolean }) {
  const { card, state, label, ratio, thumb, trial, judge, retry, close, restore, flash } = props;
  const [view, setView] = useState<{ shown: "first" | "second"; aspects: boolean } | null>(null);
  const phone = useMediaQuery(PHONE);
  const a = label(card.first) ?? "First", b = label(card.second) ?? "Second";
  const j = state.judgment;
  const split = j.preference === "split" ? Object.entries(j.aspects ?? {}) : [];
  const byAspect = () => setView({ shown: "first", aspects: true });
  const aspects = split.length > 0 && (
    <button type="button" onClick={byAspect} aria-label="Edit by aspect"
      className={cn("flex min-w-0 flex-wrap items-center gap-1 rounded-md text-left", phone ? "min-h-10 flex-1" : "w-full")}>
      {split.map(([k, side]) => (
        <span key={k} className="inline-flex h-6 items-center gap-1 rounded-md bg-brand-500/10 px-2 text-2xs text-brand-100 hover:bg-brand-500/20">
          {capital(k)} <span className="text-neutral-300">{side === "first" ? a : side === "second" ? b : "even"}</span>
        </span>
      ))}
    </button>
  );
  return (
    <section id={`compare-${card.id}`} aria-label={`Compare ${a} and ${b}`}
      className={cn("w-full max-w-lg space-y-2 rounded-xl border border-line/70 bg-surface p-2 transition-colors",
        flash && "border-brand-500/70")}>
      <div className="grid grid-cols-2 gap-1.5">
        <Thumb id={card.first} text={a} baseline={trial?.baseline_image === card.first} known={thumb(card.first)} ratio={ratio}
          picked={pickedSide(j, "first")} open={() => setView({ shown: "first", aspects: false })} />
        <Thumb id={card.second} text={b} baseline={trial?.baseline_image === card.second} known={thumb(card.second)} ratio={ratio}
          picked={pickedSide(j, "second")} open={() => setView({ shown: "second", aspects: false })} />
      </div>
      {trial && <ChangeRow trial={trial} state={state} seeds={props.seeds} judge={judge} />}
      {/* The preference and the actions keep their places as the judgment
          grows: the preference its own row on a phone, the aspects beside
          the actions there and under both elsewhere. */}
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
        <PreferRow judgment={j} judge={judge} a={a} b={b} fill={phone} byAspect={byAspect} />
        {phone && aspects}
        <div className="ml-auto flex shrink-0 items-center">
          {state.unsent && <Retry onClick={retry} />}
          <Evidence observations={props.observations} trialLabel={props.trialLabel} trialId={props.trialId} />
          {restore && <IconButton name={`Back to ${label(trial?.baseline_image ?? "") ?? "the baseline"}'s recipe`} icon={BranchBack} onClick={restore} />}
          <IconButton name="Close comparison" icon={X} onClick={close} />
        </div>
        {!phone && aspects}
      </div>
      {view && <CompareView {...props} shown={view.shown} aspects={view.aspects} onClose={() => setView(null)} />}
    </section>
  );
}

/** Over the chat: the frame with the same rows as the card, and each aspect
 * when By aspect is open. On a phone, the rows are in a sheet. */
function CompareView(props: CompareProps & { shown: "first" | "second"; aspects: boolean; onClose: () => void }) {
  const { card, state, label, thumb, trial, judge, onClose } = props;
  const phone = useMediaQuery(PHONE);
  const j = state.judgment;
  // On a phone the images come first: the aspects open when asked for.
  const [aspects, setAspects] = useState(props.aspects || (!phone && j.preference === "split"));
  const a = label(card.first) ?? "First", b = label(card.second) ?? "Second";
  const image = (id: string, text: string) => ({ id, text, known: thumb(id), baseline: trial?.baseline_image === id });
  const prefer = <PreferRow judgment={j} judge={judge} a={a} b={b} fill={phone} expanded={aspects} above={phone} byAspect={() => setAspects(v => !v)} />;
  const change = trial && <ChangeRow trial={trial} state={state} seeds={props.seeds} judge={judge} />;
  return (
    <ImageFrame label={`Compare ${a} and ${b}`} images={[image(card.first, a), image(card.second, b)]} start={props.shown === "first" ? 0 : 1} onClose={onClose}>
      {phone ? <>
        {(change || aspects) && <div className="min-h-0 space-y-2 overflow-y-auto">
          {change}
          {aspects && <AspectRows judgment={j} judge={judge} a={a} b={b} stacked />}
        </div>}
        <div className="flex shrink-0 flex-wrap justify-end">
          {prefer}
          {state.unsent && <Retry onClick={props.retry} />}
        </div>
      </> : <>
        {/* The divider sits in the gap before the preference: wrapped to
            a line of its own, that gap is clipped, the divider with it. */}
        <div className="overflow-hidden">
          <div className="-ml-6 flex flex-wrap items-center gap-y-2">
            {change && <div className="min-w-0 pl-6">{change}</div>}
            <div className="relative pl-6 before:absolute before:left-3 before:top-1.5 before:h-4 before:w-px before:bg-line">{prefer}</div>
            {state.unsent && <Retry onClick={props.retry} />}
          </div>
        </div>
        {aspects && <AspectRows judgment={j} judge={judge} a={a} b={b} />}
      </>}
    </ImageFrame>
  );
}
