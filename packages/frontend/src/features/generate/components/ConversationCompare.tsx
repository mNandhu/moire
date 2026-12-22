import { Locations } from "@/features/llm/components/Locations";
import { useFeedback } from "@/features/llm/lib/llmApi";
import { Fragment, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, Columns2, Equal, FlipHorizontal2, GitBranch, Minus, Plus, RotateCcw, TrendingDown, TrendingUp, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Dialog } from "@/components/ui/Dialog";
import { useQuietNotices } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { FACET_OPTIONS } from "@/features/llm/lib/memory";
import {
  aspectRows, caveatChips, countMarks, countText, diffChips, withAspect, withEffect, withPreference,
  type Chip, type CompareCard as Card, type Judgment, type Observation,
} from "../lib/compare";
import type { Effect, Side, Trial } from "../lib/trials";
import type { CardState } from "../hooks/useComparisons";
import { BranchBack } from "./BranchBack";
import { useOutputUrl } from "./ConversationOutput";
import { Popover } from "./Popover";
import { Gone, Tag, useThumb } from "./CompareImage";
import { Tilde } from "./Tilde";

type Icon = ComponentType<{ size?: number | string; className?: string }>;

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
/** Under a finger (or on a phone's width): targets at least 40px. */
const TOUCH = "(pointer: coarse), (max-width: 767px)";
const PHONE = "(max-width: 767px)";
const PICKED = "bg-brand-500/20 text-brand-100";
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

type SegmentOption<T extends string> = {
  value: T; text?: ReactNode; name: string; icon?: Icon; tone?: string; hover?: string;
  /** It opens something (which way the chevron points, if it has one). */
  expanded?: boolean;
};

/** One row of choices, joined like the verdict buttons: the picked one
 * tinted. Each segment says its own name (icon-only ones in a bubble,
 * above: never over the row below). */
function Segments<T extends string>({ label, lead, value, options, pick, fill, className }: {
  label: string; value?: T; pick: (v: T) => void; fill?: boolean; className?: string;
  /** What the choices are about, joined at their left. */
  lead?: ReactNode;
  options: SegmentOption<T>[];
}) {
  const touch = useMediaQuery(TOUCH);
  return (
    <div role="group" aria-label={label}
      className={cn("flex max-w-full items-stretch overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs", touch ? "h-11" : "h-7", fill ? "w-full" : "w-fit", className)}>
      {lead}
      {options.map((o, i) => {
        const on = value === o.value;
        const Icon = o.icon;
        const button = (
          <button type="button" aria-label={o.name} aria-pressed={on} aria-expanded={o.expanded} onClick={() => pick(o.value)}
            className={cn("flex h-full items-center justify-center gap-1 whitespace-nowrap transition-colors",
              o.text == null ? touch ? "w-10" : "w-8" : cn(fill ? "flex-auto px-1.5" : "px-2.5", touch && "min-w-10"),
              (i > 0 || lead != null) && "border-l border-line/60",
              on ? (o.tone ?? PICKED) : cn("text-muted hover:bg-line/60", o.hover ?? "hover:text-neutral-100"))}>
            {Icon && <Icon size={14} className="shrink-0" />}
            {o.text}
          </button>
        );
        return o.text != null ? <Fragment key={o.value}>{button}</Fragment>
          : <Tooltip key={o.value} bubble side="up" content={o.name} className="shrink-0">{button}</Tooltip>;
      })}
    </div>
  );
}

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
  const { chips, more } = diffChips(trial.diff);
  const caveats = caveatChips({ evidence: state.comparison?.evidence, baselineSeed: seeds?.baseline, outputSeed: seeds?.output })
    .map((c, i) => <ChipView key={"r" + i} chip={c} />);
  const only = trial.diff.length === 1 && chips[0].text.length <= LEAD_MAX ? chips[0] : undefined;
  const rated = only?.text ?? (trial.diff.length === 1 ? "Change" : `${trial.diff.length} changes`);
  const lead = <span className={cn("flex items-center whitespace-nowrap px-2.5", only?.tone === "user" ? "text-brand-100" : "text-neutral-200")}>{rated}</span>;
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

/** Small icon buttons at the card's corner. */
function IconButton({ name, icon: Icon, onClick }: { name: string; icon: Icon; onClick: () => void }) {
  const touch = useMediaQuery(TOUCH);
  return (
    <Tooltip bubble content={name}>
      <button type="button" aria-label={name} onClick={onClick}
        className={cn("grid shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-line/60 hover:text-neutral-100", touch ? "h-10 w-10" : "h-7 w-7")}>
        <Icon size={14} />
      </button>
    </Tooltip>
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
  const { src, gone } = useThumb(id, known);
  const [broken, setBroken] = useState(false);
  return (
    <button type="button" aria-label={`Open ${text} larger`} onClick={open} style={{ aspectRatio: ratio }}
      className={cn("relative block w-full overflow-hidden rounded-lg bg-canvas ring-offset-2 ring-offset-surface transition-shadow",
        picked && "ring-2 ring-brand-400")}>
      {gone || broken ? <Gone /> : src && <img src={src} alt="" loading="lazy" className="h-full w-full object-contain" onError={() => setBroken(true)} />}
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

/** The image as the larger view shows it: the original, else its thumbnail. */
function Full({ id, known, hidden }: { id: string; known?: string; hidden?: boolean }) {
  const original = useOutputUrl(id);
  const { src, gone } = useThumb(id, known);
  // The original failing (deleted, moved), its thumbnail; that failing too, the tile.
  const [failed, setFailed] = useState<string[]>([]);
  const url = [original, src].find(u => u && !failed.includes(u));
  return (
    <span className={cn("absolute inset-0", hidden && "invisible")}>
      {!url && (gone || failed.length) ? <Gone /> : url && <img data-insight-image={hidden ? undefined : id} src={url} alt="" className="h-full w-full object-contain" draggable={false}
        onError={() => setFailed(f => [...f, url])} />}
    </span>
  );
}

/** Reuse checks already read by the conversation. Comparing starts no new work. */
function CompareLocations({ id }: { id: string }) {
  const { data } = useFeedback(id, false);
  return data && <Locations key={id + data.at} fb={data}>{chip => (
    <div className="flex max-h-[20dvh] flex-wrap gap-1.5 overflow-auto p-0.5">
      {[...data.missed, ...data.unwanted].map((f, i) => <Fragment key={i}>{chip(f.regions)}</Fragment>)}
    </div>
  )}</Locations>;
}

const ZOOM_MAX = 3;

/** Out, the level (back to fit), in. */
function Zoom({ zoom, set }: { zoom: number; set: (z: number) => void }) {
  const touch = useMediaQuery(TOUCH);
  // Kept focusable at either end: `aria-disabled`, never `disabled`.
  const step = (name: string, Icon: Icon, to: number) => {
    const off = to < 1 || to > ZOOM_MAX;
    return (
      <button type="button" aria-label={name} aria-disabled={off} onClick={() => { if (!off) set(to); }}
        className={cn("grid h-full place-items-center", touch ? "w-10" : "w-7", off ? "text-faint/50" : "text-muted hover:bg-line/60 hover:text-neutral-100")}>
        <Icon size={14} />
      </button>
    );
  };
  return (
    <div role="group" aria-label="Zoom" className={cn("flex items-stretch overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs", touch ? "h-11" : "h-7")}>
      {step("Zoom out", Minus, zoom - 1)}
      <Tooltip bubble content={zoom > 1 ? "Fit" : null}>
        <button type="button" aria-label={`Fit, now ${zoom}×`} aria-disabled={zoom === 1} onClick={() => set(1)}
          className={cn("h-full tabular-nums", touch ? "w-10" : "w-8", zoom > 1 ? "text-neutral-100 hover:bg-line/60" : "text-muted")}>{zoom}×</button>
      </Tooltip>
      {step("Zoom in", Plus, zoom + 1)}
    </div>
  );
}

/** A press that moved further than this panned rather than tapped. */
const TAP_SLOP = 8;

/** Over the chat: the two side by side, or flipped in one place (Space, or
 * a tap) at the same zoom, with the same rows as the card, and each aspect
 * when By aspect is open. On a phone, flip only, the rows in a sheet. */
function CompareView(props: CompareProps & { shown: "first" | "second"; aspects: boolean; onClose: () => void }) {
  const { card, state, label, thumb, trial, judge, onClose } = props;
  const phone = useMediaQuery(PHONE);
  const j = state.judgment;
  const [mode, setMode] = useState<"side" | "flip">("side");
  const [shown, setShown] = useState(props.shown);
  // On a phone the images come first: the aspects open when asked for.
  const [aspects, setAspects] = useState(props.aspects || (!phone && j.preference === "split"));
  const [zoom, setZoom] = useState(1);
  const root = useRef<HTMLDivElement>(null);
  const boxes = useRef<(HTMLDivElement | null)[]>([]);
  const syncing = useRef(false);
  const press = useRef<{ x: number; y: number } | null>(null);
  useQuietNotices();
  const flip = phone || mode === "flip";
  /** The point at the middle of the view, as a fraction of the image: kept
   * there as the zoom changes and between side by side and flip. */
  const focus = useRef({ x: 0.5, y: 0.5 });
  useLayoutEffect(() => {
    for (const el of boxes.current) {
      if (!el) continue;
      el.scrollLeft = focus.current.x * el.scrollWidth - el.clientWidth / 2;
      el.scrollTop = focus.current.y * el.scrollHeight - el.clientHeight / 2;
    }
  }, [zoom, flip]);
  const a = label(card.first) ?? "First", b = label(card.second) ?? "Second";
  const isBase = (side: "first" | "second") => trial?.baseline_image === card[side];
  const other = () => setShown(s => s === "first" ? "second" : "first");
  // Each box scrolled the same, so a zoomed detail stays under the eye.
  const sync = (from: number) => {
    if (syncing.current) return;
    const src = boxes.current[from];
    if (!src) return;
    focus.current = { x: (src.scrollLeft + src.clientWidth / 2) / src.scrollWidth, y: (src.scrollTop + src.clientHeight / 2) / src.scrollHeight };
    syncing.current = true;
    boxes.current.forEach((el, i) => { if (el && i !== from) { el.scrollLeft = src.scrollLeft; el.scrollTop = src.scrollTop; } });
    requestAnimationFrame(() => { syncing.current = false; });
  };
  const box = (i: number, children: ReactNode, tap?: () => void) => (
    <div data-insight-scope className="flex h-full min-h-0 flex-col">
      <div ref={el => { boxes.current[i] = el; }} onScroll={() => sync(i)}
        className="relative flex-1 min-h-0 overflow-auto rounded-lg bg-black/30 [scrollbar-width:thin]">
        <div className="relative" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
          onPointerDown={e => { press.current = { x: e.clientX, y: e.clientY }; }}
          onClick={tap && (e => {
            const from = press.current;
            press.current = null;
            if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) <= TAP_SLOP) tap();
          })}>{children}</div>
      </div>
      <CompareLocations id={flip ? card[shown] : i ? card.second : card.first} />
    </div>
  );
  // Space flips, unless a control has focus: that one is pressed.
  const space = (e: React.KeyboardEvent) => {
    if (e.key !== " " || (e.target as HTMLElement).closest("button, a, input, textarea, select, [contenteditable], [role=listbox], [role=menu]")) return;
    e.preventDefault();
    if (e.repeat) return;
    if (!flip) setMode("flip");
    else other();
  };
  // A control pressed with the pointer leaves focus on the images, so the
  // next Space flips instead of pressing it again.
  const keepFocus = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    root.current?.focus();
  };
  const sideTag = (side: "first" | "second") => (
    <Tag text={side === "first" ? a : b} baseline={isBase(side)} className="absolute left-2 top-2 text-xs" />
  );
  const sideText = (side: "first" | "second") => (
    <span className="flex items-center gap-1 tabular-nums">{isBase(side) && <GitBranch size={12} />}{side === "first" ? a : b}</span>
  );
  const prefer = <PreferRow judgment={j} judge={judge} a={a} b={b} fill={phone} expanded={aspects} above={phone} byAspect={() => setAspects(v => !v)} />;
  const change = trial && <ChangeRow trial={trial} state={state} seeds={props.seeds} judge={judge} />;
  return (
    <Dialog open onClose={onClose} ariaLabel={`Compare ${a} and ${b}`} initialFocusRef={root}
      // The Dialog's body wrapper fills the panel, so the images take what the rows leave.
      className={cn("flex flex-col overflow-hidden p-0 [&>div]:min-h-0 [&>div:first-child]:flex [&>div:first-child]:flex-1 [&>div:first-child]:flex-col",
        phone ? "-m-4 h-[100dvh] max-h-none w-screen max-w-none rounded-none border-0" : "h-[94dvh] max-w-[min(96vw,1400px)]")}>
      <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={space} onMouseDown={keepFocus}>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line/60 px-2">
          {!phone && <Segments label="View" value={mode} pick={setMode}
            options={[{ value: "side", name: "Side by side", icon: Columns2 }, { value: "flip", name: "Flip (Space)", icon: FlipHorizontal2 }]} />}
          {flip && <Segments label="Showing" value={shown} pick={setShown}
            options={[{ value: "first", text: sideText("first"), name: `Show ${a}` }, { value: "second", text: sideText("second"), name: `Show ${b}` }]} />}
          <div className="ml-auto flex items-center gap-2">
            <Zoom zoom={zoom} set={setZoom} />
            <IconButton name="Close" icon={X} onClick={onClose} />
          </div>
        </div>
        <div className={cn("min-h-0 flex-1 p-2", !flip && "grid grid-cols-2 gap-2")}>
          {flip ? box(0, <>
            <Full id={card.first} known={thumb(card.first)} hidden={shown !== "first"} />
            <Full id={card.second} known={thumb(card.second)} hidden={shown !== "second"} />
          </>, other) : <>
            {box(0, <><Full id={card.first} known={thumb(card.first)} />{sideTag("first")}</>)}
            {box(1, <><Full id={card.second} known={thumb(card.second)} />{sideTag("second")}</>)}
          </>}
        </div>
        {phone ? (
          // The sheet grows upward: the aspects open above the row that
          // opened them, which stays under the finger.
          <div className="flex max-h-[50dvh] shrink-0 flex-col gap-2 rounded-t-2xl bg-raised px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 shadow-panel">
            {(change || aspects) && <div className="min-h-0 space-y-2 overflow-y-auto">
              {change}
              {aspects && <AspectRows judgment={j} judge={judge} a={a} b={b} stacked />}
            </div>}
            <div className="flex shrink-0 flex-wrap justify-end">
              {prefer}
              {state.unsent && <Retry onClick={props.retry} />}
            </div>
          </div>
        ) : (
          <div className="shrink-0 space-y-2 border-t border-line/60 px-3 py-2.5">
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
          </div>
        )}
      </div>
    </Dialog>
  );
}
