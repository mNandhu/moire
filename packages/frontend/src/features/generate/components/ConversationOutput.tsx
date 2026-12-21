import { fixText } from "../lib/fixText";
import { useState, type ReactNode } from "react";
import { GitBranch, Sparkles } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { errorText } from "@/lib/api";
import { imageFileUrl, resolveMediaUrl } from "@/lib/media";
import type { StepItem } from "@/lib/stepList";
import { useCheck, useFeedback } from "@/features/llm/lib/llmApi";
import { feedbackCounts, suggestedRemoval } from "@/features/llm/lib/feedback";
import { Input } from "@/components/ui/Input";
import { Picker } from "@/components/ui/Picker";
import { FACETS, VERDICT_LABELS, VERDICTS, type Verdict, type VerdictKind } from "../lib/brief";

/** The user's own verdict on an output, kept in the branch's brief. */
export type OutputVerdict = {
  current?: Verdict;
  set: (verdict: VerdictKind, facet?: string, note?: string) => void;
  clear: () => void;
};

/** Works, off or mixed, then optionally what it is about and why: never asked. */
function VerdictControl({ number, verdict }: { number: number; verdict: OutputVerdict }) {
  const { current, set, clear } = verdict;
  const [note, setNote] = useState(current?.note ?? "");
  const [was, setWas] = useState(current?.note);
  if (was !== current?.note) { setWas(current?.note); setNote(current?.note ?? ""); }
  return (
    <div className="space-y-1.5">
      {/* Portalled, so the history's scroll edge never cuts the menu off. */}
      <DropdownMenu variant="link" size="sm" portal aria-label={`Your verdict on #${number}`}
        label={current ? VERDICT_LABELS[current.verdict] : "Your verdict"} items={[
          ...VERDICTS.map(v => ({ label: VERDICT_LABELS[v], onClick: () => set(v, current?.facet, current?.note) })),
          ...(current ? [{ label: "Clear verdict", divider: true, onClick: clear }] : []),
        ]} />
      {current && <div className="flex flex-wrap items-center gap-1.5">
        <Picker aria-label="About" portal value={current.facet ?? ""} placeholder="Any aspect"
          onChange={f => set(current.verdict, f || undefined, current.note)}
          options={[{ value: "", label: "Any aspect" }, ...FACETS.map(f => ({ value: f, label: f[0].toUpperCase() + f.slice(1) }))]} />
        <form className="min-w-24 flex-1" onSubmit={e => { e.preventDefault(); set(current.verdict, current.facet, note); }}>
          <Input className="h-8 text-xs" aria-label={`Why, for #${number}`} placeholder="Why" maxLength={300} value={note}
            onChange={e => setNote(e.target.value)}
            onBlur={() => { if (note.trim() !== (current.note ?? "")) set(current.verdict, current.facet, note); }} />
        </form>
      </div>}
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

export function ConversationOutput({ image, number, active, select, vision, fix, take, strip, pick, build, verdict }: {
  image: StepItem; number: number; active: boolean; select: () => void;
  vision: boolean; fix: (message: string) => void;
  /** Takes the output's settings and seed into the draft, its prompt too when asked. */
  take?: (withPrompt: boolean) => void;
  /** The batch's other outputs, under the image. */
  strip?: ReactNode;
  /** Ask the model to review this one once its check is in; `picked`, it is
   * the one asked about. */
  pick?: { picked: boolean; onPick: () => void };
  /** Build the conversation from this output: `baseline`, it already is. */
  build?: { baseline: boolean; run?: () => void };
  verdict?: OutputVerdict;
}) {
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
          {pick && (pick.picked
            ? <span className="flex shrink-0 items-center gap-1 text-brand-300"><Sparkles size={12} />Up for review</span>
            : <Button size="sm" variant="ghost" className="shrink-0 px-0" onClick={pick.onPick}><Sparkles size={13} />Review this one</Button>)}
          {/* As tall as the button beside it, so the two sit on one line. */}
          {take && <div className="flex h-8 items-center"><DropdownMenu variant="link" size="sm" label="Use image" items={[
            { label: "Settings and seed", onClick: () => take(false) },
            { label: "Settings, seed and prompt", onClick: () => take(true) },
          ]} /></div>}
        </div>
        {build && (build.baseline
          ? <p className="flex items-center gap-1 text-brand-300"><GitBranch size={12} />Building from this</p>
          : build.run && <Button size="sm" variant="ghost" className="px-0" onClick={build.run}><GitBranch size={13} />Build from this</Button>)}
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
