import { SaveExample } from "./ConversationMemory";
import { Tilde } from "./Tilde";
import { ComparePick, type CompareOption } from "./ComparePick";
import { fixText } from "../lib/fixText";
import { useState, type ComponentType, type ReactNode } from "react";
import { Check, ChevronDown, GitBranch, Pencil, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { errorText } from "@/lib/api";
import { imageFileUrl, resolveMediaUrl } from "@/lib/media";
import type { StepItem } from "@/lib/stepList";
import { useCheck, useFeedback } from "@/features/llm/lib/llmApi";
import { feedbackCounts, suggestedRemoval } from "@/features/llm/lib/feedback";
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
function VerdictControl({ number, verdict }: { number: number; verdict: OutputVerdict }) {
  const { current, set, clear } = verdict;
  const [note, setNote] = useState<string>();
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
    ...(current ? [{ label: "Clear verdict", icon: <X size={14} className="shrink-0 text-muted" />, divider: true, onClick: clear }] : []),
  ];
  // Portalled, so the history's scroll edge never cuts the menu off.
  // None yet: the three, one click each.
  if (!current) return (
    <div role="group" aria-label={`Your verdict on #${number}`} className="flex w-fit items-center rounded-lg border border-line/70 bg-canvas/60">
      {SHOWN.map((v, i) => {
        const Icon = VERDICT_ICON[v];
        return (
          <Tooltip key={v} bubble content={VERDICT_LABELS[v]}>
            <button type="button" aria-label={VERDICT_LABELS[v]} onClick={() => set(v)}
              className={cn("grid h-7 w-8 place-items-center text-muted transition-colors hover:bg-line/60", VERDICT_HOVER[v],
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
    <div data-verdict-card className="w-fit min-w-0 max-w-full overflow-hidden rounded-lg border border-line/70 bg-canvas/60 text-xs transition-colors focus-within:border-brand-500/70">
      <DropdownMenu below portal aria-label={`Your verdict on #${number}`} items={items} trigger={
        <span className={cn("flex h-7 items-center gap-1.5 whitespace-nowrap px-2.5 font-medium", VERDICT_TONE[current.verdict])}>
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
            <span className={cn("flex h-7 items-center gap-1 whitespace-nowrap rounded-bl-lg pl-2.5 pr-1.5 hover:text-neutral-100", current.facet ? "text-neutral-200" : "text-muted")}>
              {label ?? "Any aspect"}
              <ChevronDown size={12} className={cn("text-faint transition-transform", open && "rotate-180")} />
            </span>
          )} />
        <span aria-hidden className="h-3.5 w-px shrink-0 bg-line" />
        {editing ? (
          <form className="flex min-w-0 flex-1" onSubmit={e => { e.preventDefault(); commit(); }}>
            <input autoFocus className="h-7 w-48 min-w-0 flex-1 bg-transparent px-2 text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none"
              aria-label={`Why, for #${number}`} placeholder="Why" maxLength={300} value={note}
              onChange={e => setNote(e.target.value)} onBlur={commit}
              onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setNote(undefined); } }} />
          </form>
        ) : (
          <button type="button" className="group flex min-h-7 min-w-0 items-center gap-1.5 rounded-br-lg px-2 py-1 text-left text-muted hover:text-neutral-100"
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

export function ConversationOutput({ image, number, active, select, vision, fix, take, strip, build, compare, verdict }: {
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
  verdict?: OutputVerdict;
}) {
  const [saveExample, setSaveExample] = useState(false);
  const { data: feedback } = useFeedback(image._id, vision, active);
  const run = useCheck(image._id, vision);
  const original = useOutputUrl(image.thumb_url ? undefined : image._id);
  const counts = feedback && !feedback.outdated ? feedbackCounts(feedback) : null;
  const matched = counts ? counts.tagger + counts.llm : 0;
  const total = counts ? matched + counts.absent + counts.partial : 0;
  const misses = feedback?.missed.filter(m => m.verdict !== "tagger_missed" && !suggestedRemoval(feedback, m.tag)) ?? [];
  return (
    <div className="flex items-start gap-3 py-1">
      <div className="min-w-0 max-w-[54%] space-y-2">
        <button aria-label={`Select output #${number}`} aria-pressed={active} onClick={select}
          className="block max-w-full overflow-hidden rounded-xl aria-pressed:ring-2 aria-pressed:ring-brand-400">
          <img loading="lazy" className="max-h-[54dvh] max-w-full object-contain"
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
        {(build || compare) && <div className="flex flex-wrap items-center gap-x-4">
          {build && (build.baseline
            ? <p className="flex h-8 items-center gap-1 text-brand-300"><GitBranch size={12} />Continuing from this</p>
            : build.run && <Tooltip content="Takes this image's prompt, settings and seed. What you try next is compared with it, and you can come back to it any time.">
                <Button size="sm" variant="ghost" className="px-0" onClick={build.run}><GitBranch size={13} />Continue from this</Button>
              </Tooltip>)}
          {compare && <ComparePick number={number} options={compare.options} pick={compare.pick} />}
        </div>}
        {saveExample && <SaveExample image={image._id} initialOpen={saveExample} onClose={() => setSaveExample(false)} />}
        {verdict && <VerdictControl key={image._id} number={number} verdict={verdict} />}
        {feedback?.outdated && <p>Outdated check</p>}
        {feedback && counts && <>
          {total > 0 && <p className="font-medium tabular-nums text-neutral-100">{matched}/{total} tags matched</p>}
          {feedback.summary && <p className="leading-relaxed">{feedback.summary}</p>}
          {misses.map(m => (
            <p key={m.tag}>
              <span className={m.verdict === "absent" ? "text-amber-300" : "text-sky-300"}>
                {m.verdict === "absent" ? "Missing" : "Partial"} · {m.tag.replace(/_/g, " ")}
              </span>
              {m.note && <span className="mt-0.5 block">{m.note}</span>}
            </p>
          ))}
          {feedback.unwanted.map((m, i) => <p key={i}>Unexpected · {m.what}{m.note && ": " + m.note}</p>)}
          {feedback.fixes.map((f, i) => (
            <p key={i}><span className="text-brand-300">{fixText(f)}</span> {f.why}</p>
          ))}
          {counts.llm > 0 && <div>
            <p className="mb-1 text-emerald-300">Tagger missed · {counts.llm}</p>
            {feedback.missed.filter(m => m.verdict === "tagger_missed").map(m =>
              <p key={m.tag} className="leading-5"><span className="text-neutral-200">{m.tag.replace(/_/g, " ")}</span>{m.note && " · " + m.note}</p>)}
          </div>}
          {feedback.matched.length > 0 && <div>
            <p className="mb-1 text-brand-300">Tagger found · {feedback.matched.length}</p>
            <p className="leading-5">{feedback.matched.join(", ").replace(/_/g, " ")}</p>
          </div>}
          {feedback.fixes.length > 0 && <button className="block text-brand-300 hover:underline" onClick={() => {
            select();
            fix(feedback.fixes.map(fixText).join("; "));
          }}>Refine with fixes</button>}
          <Button size="sm" variant="ghost" className="px-0" pending={run.busy} onClick={run.start}>{run.busy ? "Checking…" : "Check again"}</Button>
        </>}
        {vision && !counts && <button disabled={run.busy} aria-busy={run.busy || undefined} onClick={run.start}
          className="block text-brand-300 hover:underline disabled:cursor-default disabled:text-muted disabled:no-underline">
          {run.busy ? "Checking…" : feedback ? "Check again" : "Check image"}
        </button>}
        {run.error && <p role="alert">{errorText(run.error)}</p>}
      </div>
    </div>
  );
}
