import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { errorText } from "@/lib/api";
import { imageFileUrl, resolveMediaUrl } from "@/lib/media";
import type { StepItem } from "@/lib/stepList";
import { useCheck, useFeedback } from "@/features/llm/lib/llmApi";
import { feedbackCounts, suggestedRemoval } from "@/features/llm/lib/feedback";

export function useOutputUrl(id?: string) {
  return useQuery({
    queryKey: ["conversation-image", id],
    queryFn: () => resolveMediaUrl(imageFileUrl(id!)),
    enabled: !!id,
    staleTime: 60000,
  }).data;
}

export function ConversationOutput({ image, number, active, select, vision, fix, take, strip, pick }: {
  image: StepItem; number: number; active: boolean; select: () => void;
  vision: boolean; fix: (message: string) => void;
  /** Takes the output's settings and seed into the draft, its prompt too when asked. */
  take?: (withPrompt: boolean) => void;
  /** The batch's other outputs, under the image. */
  strip?: ReactNode;
  /** Ask the model to review this one once its check is in; `picked`, it is
   * the one asked about. */
  pick?: { picked: boolean; onPick: () => void };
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
        <div className="flex items-start gap-2">
          <div className="mr-auto">
            <span className="font-medium text-neutral-100">#{number}</span>
            {active && <span className="ml-2 text-brand-300">Active</span>}
            <p className="text-faint">{image.width} × {image.height}</p>
          </div>
          {pick && (pick.picked
            ? <span className="flex shrink-0 items-center gap-1 text-brand-300"><Sparkles size={12} />Up for review</span>
            : <Button size="sm" variant="ghost" className="shrink-0" onClick={pick.onPick}><Sparkles size={13} />Review this one</Button>)}
          {take && <DropdownMenu variant="link" size="sm" label="Use image" items={[
            { label: "Settings and seed", onClick: () => take(false) },
            { label: "Settings, seed and prompt", onClick: () => take(true) },
          ]} />}
        </div>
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
            <p key={i}><span className="text-brand-300">{f.op} {f.tag.replace(/_/g, " ")} · {f.where}</span> {f.why}</p>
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
            fix(feedback.fixes.map(f => `${f.op} ${f.tag} in ${f.where}`).join(", "));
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
