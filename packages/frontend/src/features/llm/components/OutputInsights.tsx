import { Locations } from "./Locations";
import { Fragment, Suspense, useContext, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchImage, imageDocKey } from "@/features/images/lib/imageApi";
import type { RemixFix } from "@/features/generate/lib/generateForm";
import { formatTag, isAiTag } from "@/features/tags/lib/tags";
import { History, ImagePlus, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { errorText } from "@/lib/api";
import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import { useFeedback, useFeedbackRun, usePendingCheck, type Feedback } from "../lib/llmApi";
import { correction, fixOutcome, termText } from "../lib/corrections";
import { AssistantContext } from "@/features/generate/components/AssistantProvider";
import { feedbackCounts, verdicts } from "../lib/feedback";
import { FIX_OP } from "../lib/fixOps";
import { preloadablePage } from "@/lib/lazyPage";
import type { Results as ResultsView } from "./FeedbackPanel";

/** The whole report, read when one is first unfolded. */
const { Page: Results } = preloadablePage<Parameters<typeof ResultsView>[0]>(() => import("./FeedbackPanel").then(m => ({ default: m.Results })));

export function OutputInsights({ id, fixes = [], first }: {
  id: string;
  fixes?: RemixFix[];
  /** Heads the row, there without an LLM too. */
  first?: ReactNode;
}) {
  const assistant = useContext(AssistantContext);
  if (!assistant?.settings) return first ? <div className="mt-1.5 flex">{first}</div> : null;
  const { attach, reference, settings, form } = assistant;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted">
      {first}
      {!form.remix && (
        <Button size="sm" variant="ghost" active={reference === id} aria-pressed={reference === id}
          onClick={() => attach(reference === id ? null : id)}>
          <ImagePlus size={13} /> {reference === id ? "Attached to assistant" : "Use in assistant"}
        </Button>
      )}
      {fixes.length > 0 && <FixOutcomes id={id} fixes={fixes} />}
      <Insights id={id} auto={settings.check_generated} />
    </div>
  );
}

function Insights({ id, auto }: { id: string; auto: boolean }) {
  // A check asked for by hand elsewhere shows here too.
  const pending = usePendingCheck(id, true);
  const run = useFeedbackRun(id);
  const waiting = (auto && pending.isLoading) || !!pending.data?.pending;
  const result = useFeedback(id, !waiting, auto);
  const fb = result.data;
  const error = run.error || result.error;
  if (waiting || run.busy || result.isLoading) {
    return <div role="status" className="flex items-center gap-2 px-2"><Loader2 size={13} className="animate-spin" />
      Checking…</div>;
  }
  if (!fb) return (
    <div>
      {error && <div className="text-red-300">{errorText(error)}</div>}
      <Button size="sm" variant="ghost" onClick={run.start}><Sparkles size={13} /> {error ? "Check again" : "Check image"}</Button>
    </div>
  );
  const counts = feedbackCounts(fb);
  const { absent, partial, found } = verdicts(fb);
  return (
    <div className="min-w-0 basis-full space-y-2 rounded-lg border border-line bg-raised/30 p-3">
      <div className="flex items-center gap-1.5 font-medium text-brand-200"><Sparkles size={13} /> Insights
        {fb.outdated && <span className="inline-flex items-center gap-1 font-normal text-amber-200"><History size={12} /> Outdated
          <Button size="sm" variant="ghost" onClick={run.start}>Check now</Button></span>}
      </div>
      <p className="leading-relaxed text-neutral-100">{fb.summary}</p>
      <Locations key={fb.at} fb={fb}>{(chip) => (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-emerald-300">{counts.tagger + counts.llm} matched</span>
          {fb.fixes.filter((f) => f.where === "positive" && f.op === "remove").map((f) => (
            <span key={f.tag} className="text-red-300">Suggested removal · {formatTag(f.tag)}</span>
          ))}
          {absent.map((m) => <span key={m.tag} className="text-amber-300">Missing · {formatTag(m.tag)}</span>)}
          {partial.map((m) => <span key={m.tag} className="text-sky-300">Partial · {chip(m.regions) ?? formatTag(m.tag)}</span>)}
          {fb.unwanted.map((u, i) => <span key={i} className="text-rose-300">Unexpected · {chip(u.regions) ?? u.what}</span>)}
          {found.map((m) => <Fragment key={m.tag}>{chip(m.regions)}</Fragment>)}
        </div>
      )}</Locations>
      {fb.fixes.length > 0 && <Corrections key={fb.at} feedback={fb} />}
      <details><summary className="cursor-pointer">Show details</summary>
        <div className="pt-3"><Suspense fallback={null}><Results fb={fb} inline /></Suspense></div>
      </details>
    </div>
  );
}

/** The check's fixes as edits to this draft. Keyed by the check: what was
 * applied is a new check's to find again. */
function Corrections({ feedback }: { feedback: Feedback }) {
  const assistant = useContext(AssistantContext);
  const [accepted, setAccepted] = useState<Record<number, string>>({});
  if (!assistant) return null;
  const { form, setForm, layers } = assistant;
  const positive = new Set(layers.flatMap((l) => l.tags?.filter((t) => !t.dropped).map((t) => t.tag)
    ?? promptTerms(l.text ?? "").map((t) => t.name)));
  const negative = new Set(promptTerms(form.negativePreset?.text ?? "").map((t) => t.name));
  return (
    <details>
      <summary className="cursor-pointer font-medium text-brand-200">Improve prompt</summary>
      {feedback.fixes.map((fix, i) => {
        const field = fix.where === "negative" ? "negative" : "prompt";
        const edit = correction(form[field], fix, field === "negative" ? negative : positive);
        return (
          <div key={i} className="mt-2 space-y-1 border-t border-line pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <span>{field === "negative" ? "Negative" : "Prompt"}</span>
              {accepted[i] != null && termText(accepted[i], fix.tag) === termText(form[field], fix.tag) ? <span role="status">Applied · {formatTag(fix.tag)}</span> : edit ? (
                <>
                  {edit.before && <del className="text-red-300">− {edit.before}</del>}
                  {edit.after && <span className="text-emerald-300">+ {edit.after}</span>}
                  <Button className="ml-auto" size="sm" onClick={() => {
                    setForm((f) => f[field] === form[field] ? { ...f, [field]: edit.next } : f);
                    setAccepted((old) => ({ ...old, [i]: edit.next }));
                  }}>Apply</Button>
                </>
              ) : <span>{formatTag(fix.tag)} · No matching edit in this draft</span>}
            </div>
            <p>{fix.why}</p>
          </div>
        );
      })}
    </details>
  );
}

/** Whether each fix tried in the remix took in this output: its AI tags, and
 * its LLM check where it has one. The user decides what to keep. */
function FixOutcomes({ id, fixes }: { id: string; fixes: RemixFix[] }) {
  const { data: doc } = useQuery({ queryKey: imageDocKey(id), queryFn: ({ signal }) => fetchImage(id, { signal }) });
  const { data: fb } = useFeedback(id, true);
  if (!doc) return null;
  const ai = new Set(doc.tags.filter(isAiTag));
  return (
    <ul aria-label="Fixes tried" className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 px-2">
      {fixes.map((f) => {
        const took = doc.has_ai_tags ? fixOutcome(f, ai, fb) : null;
        return (
          <li key={`${f.where}:${f.tag}`} className={took === true ? "text-emerald-300" : took === false ? "text-amber-300" : "text-faint"}>
            {took === true ? "Took" : took === false ? "Didn't take" : "Not known yet"} · {FIX_OP[f.op].done.toLowerCase()}
            {f.where === "negative" ? " in the negative" : ""} {formatTag(f.tag)}
          </li>
        );
      })}
    </ul>
  );
}
