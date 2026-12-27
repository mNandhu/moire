import { formatTag } from "@/features/tags/lib/tags";
import { Locations } from "@/features/llm/components/Locations";
import { SaveExample } from "./ConversationMemory";
import { Tilde } from "./Tilde";
import { TOUCH } from "./Segments";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { MoreSeedsButton } from "./MoreSeeds";
import { ComparePick, type CompareOption } from "./ComparePick";
import { fixText } from "../lib/fixText";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Check, ChevronDown, GitBranch, Pencil, RotateCcw, Sparkles, WandSparkles, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { errorText } from "@/lib/api";
import { imageFileUrl, resolveMediaUrl } from "@/lib/media";
import type { StepItem } from "@/lib/stepList";
import { useCheck, useFeedback, type Feedback } from "@/features/llm/lib/llmApi";
import { feedbackCounts, seenTags, verdicts } from "@/features/llm/lib/feedback";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { FACETS, VERDICT_LABELS, type Verdict, type VerdictKind } from "../lib/brief";

/** The user's own verdict on an output, kept in the branch's brief. */
export type OutputVerdict = {
  current?: Verdict;
  set: (verdict: VerdictKind, facet?: string, note?: string) => void;
  clear: () => void;
};

/** Liked, mixed in the middle, then disliked. */
const SHOWN: readonly VerdictKind[] = ["works", "mixed", "off"];

const VERDICT_ICON: Record<VerdictKind, ComponentType<{ size?: number | string; className?: string }>> = { works: ThumbsUp, off: ThumbsDown, mixed: Tilde };
const VERDICT_ICON_TONE: Record<VerdictKind, string> = { works: "text-emerald-300", off: "text-amber-300", mixed: "text-sky-300" };
const VERDICT_HOVER: Record<VerdictKind, string> = { works: "hover:text-emerald-300", off: "hover:text-amber-300", mixed: "hover:text-sky-300" };
const VERDICT_TONE: Record<VerdictKind, string> = { works: "bg-emerald-400/15 text-emerald-200", off: "bg-amber-400/15 text-amber-200", mixed: "bg-sky-400/15 text-sky-200" };

/** The verdict given, on an output's small thumbnail. */
export function VerdictMark({ verdict }: { verdict?: VerdictKind }) {
  if (!verdict) return null;
  const Icon = VERDICT_ICON[verdict];
  return (
    <span role="img" aria-label={VERDICT_LABELS[verdict]} className={cn("absolute right-0 top-0 rounded-bl bg-black/70 p-1", VERDICT_ICON_TONE[verdict])}>
      <Icon size={11} />
    </span>
  );
}

/** Works, off or mixed, then optionally what it is about and why: never asked. */
export function VerdictControl({ number, verdict, tall }: {
  number: number; verdict: OutputVerdict;
  /** A finger's height under a finger: in the larger view. */
  tall?: boolean;
}) {
  const touch = useMediaQuery(TOUCH) && tall;
  const height = touch ? "h-11" : "h-7";
  const { current, set, clear } = verdict;
  const [note, setNote] = useState<string>();
  // Given or cleared, the button pressed goes: on to what stands there now.
  const root = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const given = !!current;
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) root.current?.querySelector<HTMLElement>('[aria-haspopup="menu"], button')?.focus({ preventScroll: true });
  }, [given]);
  const editing = note != null;
  // Enter or leaving the field keeps the reason, Escape drops the edit.
  const commit = () => {
    if (current && note != null && note.trim() !== (current.note ?? "")) set(current.verdict, current.facet, note);
    setNote(undefined);
  };
  const items = [
    ...SHOWN.map(v => {
      const Icon = VERDICT_ICON[v];
      return {
        label: VERDICT_LABELS[v], icon: <Icon size={14} className={cn("shrink-0", VERDICT_ICON_TONE[v])} />,
        hint: current?.verdict === v ? <Check size={14} className="text-brand-300" /> : undefined,
        onClick: () => set(v, current?.facet, current?.note),
      };
    }),
    ...(current ? [{ label: "Clear verdict", icon: <X size={14} className="shrink-0 text-muted" />, divider: true, onClick: () => { pressed.current = true; clear(); } }] : []),
  ];
  // Portalled, so the history's scroll edge never cuts the menu off.
  // None yet: the three, one click each.
  if (!current) return (
    <div ref={root} role="group" aria-label={`Your verdict on #${number}`} className="flex w-fit items-center rounded-lg border border-line/70 bg-canvas/60">
      {SHOWN.map((v, i) => {
        const Icon = VERDICT_ICON[v];
        return (
          <Tooltip key={v} bubble content={VERDICT_LABELS[v]}>
            <button type="button" aria-label={VERDICT_LABELS[v]} onClick={() => { pressed.current = true; set(v); }}
              className={cn("grid place-items-center text-muted transition-colors hover:bg-line/60", VERDICT_HOVER[v], height, touch ? "w-11" : "w-8",
                i === 0 && "rounded-l-lg", i === SHOWN.length - 1 && "rounded-r-lg", i > 0 && "border-l border-line/60")}>
              <Icon size={14} />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
  const CurrentIcon = VERDICT_ICON[current.verdict];
  // Given, the verdict heads a small card with what it is about and why.
  return (
    <div ref={root} data-verdict-card className="w-fit min-w-0 max-w-full overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs transition-colors focus-within:border-brand-500/70">
      <DropdownMenu below portal aria-label={`Your verdict on #${number}`} items={items} trigger={
        <span className={cn("flex items-center gap-1.5 whitespace-nowrap px-2.5 font-medium", height, VERDICT_TONE[current.verdict])}>
          <CurrentIcon size={13} className="shrink-0" />
          {VERDICT_LABELS[current.verdict]}
          <ChevronDown size={12} className="text-faint" />
        </span>
      } />
      {/* What it is about, then why. */}
      <div className="flex min-h-7 min-w-0 items-center border-t border-line/60">
        <Picker aria-label="About" portal value={current.facet ?? ""}
          onChange={f => set(current.verdict, f || undefined, current.note)}
          options={[{ value: "", label: "Any aspect" }, ...FACETS.map(f => ({ value: f, label: f[0].toUpperCase() + f.slice(1) }))]}
          trigger={({ open, label }) => (
            <span className={cn("flex items-center gap-1 whitespace-nowrap rounded-bl-lg pl-2.5 pr-1.5 hover:text-neutral-100", height, current.facet ? "text-neutral-200" : "text-muted")}>
              {label ?? "Any aspect"}
              <ChevronDown size={12} className={cn("text-faint transition-transform", open && "rotate-180")} />
            </span>
          )} />
        <span aria-hidden className="h-3.5 w-px shrink-0 bg-line" />
        {editing ? (
          <form className="flex min-w-0 flex-1" onSubmit={e => { e.preventDefault(); commit(); }}>
            <input autoFocus className={cn("w-48 min-w-0 flex-1 bg-transparent px-2 text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none", height)}
              aria-label={`Why, for #${number}`} placeholder="Why" maxLength={300} value={note}
              onChange={e => setNote(e.target.value)} onBlur={commit}
              onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setNote(undefined); } }} />
          </form>
        ) : (
          <button type="button" className={cn("group flex min-w-0 items-center gap-1.5 rounded-br-lg px-2 py-1 text-left text-muted hover:text-neutral-100", touch ? "min-h-11" : "min-h-7")}
            aria-label={current.note ? `Edit why, for #${number}` : `Add why, for #${number}`}
            onClick={() => setNote(current.note ?? "")}>
            {current.note ? <span className="min-w-0 text-neutral-300 [overflow-wrap:anywhere]">{current.note}</span> : "Why"}
            <Pencil size={11} className="shrink-0 text-faint group-hover:text-muted" />
          </button>
        )}
      </div>
    </div>
  );
}

export function useOutputUrl(id?: string) {
  return useQuery({
    queryKey: ["conversation-image", id],
    queryFn: () => resolveMediaUrl(imageFileUrl(id!)),
    enabled: !!id,
    staleTime: 60000,
  }).data;
}

export function ConversationOutput({ image, number, active, select, vision, fix, take, strip, build, compare, seeds, verdict }: {
  image: StepItem; number: number; active: boolean; select: () => void;
  vision: boolean; fix: (message: string) => void;
  /** Takes the output's settings and seed into the draft, its prompt too when asked. */
  take?: (withPrompt: boolean) => void;
  /** The batch's other outputs, under the image. */
  strip?: ReactNode;
  /** Build the conversation from this output: `baseline`, it already is. */
  build?: { baseline: boolean; run?: () => void };
  /** Compare this output with another of the thread's. */
  compare?: { options: CompareOption[]; pick: (other: string) => void };
  /** Queue more like it, on new seeds. */
  seeds?: { run: (count: number) => void; pending: boolean };
  verdict?: OutputVerdict;
}) {
  const [saveExample, setSaveExample] = useState(false);
  const { data: feedback } = useFeedback(image._id, vision, active);
  const run = useCheck(image._id, vision);
  const original = useOutputUrl(image.thumb_url ? undefined : image._id);
  const checked = feedback && !feedback.outdated;
  return (
    <div data-insight-scope className="flex items-start gap-3 py-1">
      <div className="min-w-0 max-w-[54%] space-y-2">
        <button aria-label={`Select output #${number}`} aria-pressed={active} onClick={select}
          className="relative block max-w-full overflow-hidden rounded-xl aria-pressed:ring-2 aria-pressed:ring-brand-400">
          <img data-insight-image={image._id} loading="lazy" className="max-h-[54dvh] max-w-full object-contain"
            src={image.thumb_url ?? original} alt={`Output #${number}`} />
        </button>
        {strip}
      </div>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere] space-y-2 pt-1 text-xs text-muted">
        {/* Wraps rather than squeezing each control to a letter a line on a phone. */}
        <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
          <div className="mr-auto whitespace-nowrap">
            <span className="font-medium text-neutral-100">#{number}</span>
            {active && <span className="ml-2 text-brand-300">Active</span>}
            <p className="text-faint">{image.width} × {image.height}</p>
          </div>
          {/* As tall as the button beside it, so the two sit on one line. */}
          {take && <div className="flex h-8 items-center"><DropdownMenu variant="link" size="sm" label="Use image" items={[
            { label: "Settings and seed", onClick: () => take(false) },
            { label: "Settings, seed and prompt", onClick: () => take(true) },
            { label: "Save visual example", onClick: () => setSaveExample(true) },
          ]} /></div>}
        </div>
        {(build || compare || seeds) && <div className="flex flex-wrap items-center gap-x-4">
          {build && (build.baseline
            ? <p className="flex h-8 items-center gap-1 text-brand-300"><GitBranch size={12} />Continuing from this</p>
            : build.run && <Tooltip content="Takes this image's prompt, settings and seed. What you try next is compared with it, and you can come back to it any time.">
                <Button size="sm" variant="ghost" className="px-0" onClick={build.run}><GitBranch size={13} />Continue from this</Button>
              </Tooltip>)}
          {compare && <ComparePick number={number} options={compare.options} pick={compare.pick} />}
          {seeds && <MoreSeedsButton {...seeds} />}
        </div>}
        {saveExample && <SaveExample image={image._id} initialOpen={saveExample} onClose={() => setSaveExample(false)} />}
        {verdict && <VerdictControl key={image._id} number={number} verdict={verdict} />}
        {feedback?.outdated && <p>Outdated check</p>}
        {checked && (
          <OutputCheck key={image._id + feedback.at} fb={feedback} busy={run.busy} check={run.start}
            refine={() => {
              select();
              fix(feedback.fixes.map(fixText).join("; "));
            }} />
        )}
        {vision && !checked && <button disabled={run.busy} aria-busy={run.busy || undefined} onClick={run.start}
          className="block text-brand-300 hover:underline disabled:cursor-default disabled:text-muted disabled:no-underline">
          {run.busy ? "Checking…" : feedback ? "Check again" : "Check image"}
        </button>}
        {run.error && <p role="alert">{errorText(run.error)}</p>}
      </div>
    </div>
  );
}

/** The verdict, its evidence and the edit stay together. Only the tagger's
 * raw list folds away. */
function OutputCheck({ fb, busy, check, refine }: {
  fb: Feedback; busy: boolean; check: () => void; refine: () => void;
}) {
  const counts = feedbackCounts(fb);
  const matched = counts.tagger + counts.llm;
  const total = matched + counts.absent + counts.partial;
  const { absent, partial, found, removals } = verdicts(fb);
  const seen = seenTags(fb);
  const groups = [
    { label: "Missing", tone: "text-amber-300", items: absent },
    { label: "Partial", tone: "text-sky-300", items: partial },
    { label: "Unexpected", tone: "text-rose-300", items: fb.unwanted },
    { label: "Suggested removal", tone: "text-rose-300", items: removals },
    { label: "Tagger missed", tone: "text-emerald-300", items: found },
  ];
  return (
    <section aria-label="AI Insights" className="rounded-xl border border-line/60 bg-raised/30 px-2.5 py-1">
      <div className="flex items-center gap-2">
        {total > 0 ? <>
          <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0 -rotate-90" aria-hidden>
            <circle cx="10" cy="10" r="8" fill="none" strokeWidth="3" stroke="currentColor" className="text-line" />
            <circle cx="10" cy="10" r="8" fill="none" strokeWidth="3" stroke="currentColor" strokeLinecap={matched ? "round" : "butt"}
              pathLength="100" strokeDasharray={`${100 * matched / total} 100`} className="text-emerald-400" />
          </svg>
          <span className="tabular-nums"><strong className="font-medium text-neutral-100">{matched}/{total}</strong> matched</span>
        </> : <Sparkles size={14} className="text-brand-300" />}
        <Tooltip bubble content="Check again" className="ml-auto">
          <Button size="sm" variant="ghost" aria-label="Check again" className="w-8 px-0 [@media(pointer:coarse)]:size-10"
            pending={busy} onClick={check}><RotateCcw size={13} /></Button>
        </Tooltip>
      </div>
      {fb.summary && <p className="pb-2 leading-relaxed text-neutral-300">{fb.summary}</p>}
      <Locations fb={fb}>
        {chip => groups.map(({ label, tone, items }) => items.length > 0 && (
          <div key={label} className="space-y-1.5 border-t border-line/60 py-2">
            <h4 className={cn("flex items-center gap-1.5 font-medium", tone)}>
              <span className="size-1.5 rounded-full bg-current" />{label}
              <span className="tabular-nums text-faint">{items.length}</span>
            </h4>
            {items.map((item, i) => (
              <div key={i} className="leading-relaxed">
                {chip(item.regions) ?? <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-neutral-100">
                  {"tag" in item ? formatTag(item.tag) : item.what}
                </span>}
                {item.note && <span className="ml-1.5">{item.note}</span>}
              </div>
            ))}
          </div>
        ))}
      </Locations>
      {fb.fixes.length > 0 && (
        <div className="space-y-1 border-t border-line/60 pt-2">
          {fb.fixes.map((f, i) => (
            <p key={i} className="leading-relaxed"><span className="font-medium text-brand-200">{fixText(f)}</span> {f.why}</p>
          ))}
          <Button size="sm" variant="ghost" className="px-0 text-brand-300 [@media(pointer:coarse)]:min-h-10" onClick={refine}>
            <WandSparkles size={13} /> Refine with fixes
          </Button>
        </div>
      )}
      {seen.length > 0 && <details className="group border-t border-line/60">
        <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-brand-300 [@media(pointer:coarse)]:min-h-10">
          <span className="size-1.5 rounded-full bg-current" />Tagger found
          <span className="tabular-nums text-faint">{seen.length}</span>
          <ChevronDown size={12} className="ml-auto group-open:rotate-180" />
        </summary>
        <div className="flex flex-wrap gap-1 pb-2">{seen.map(tag => (
          <span key={tag} className="rounded-md bg-brand-400/10 px-1.5 py-0.5">{formatTag(tag)}</span>
        ))}</div>
      </details>}
    </section>
  );
}
