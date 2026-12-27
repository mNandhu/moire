import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatTag } from "@/features/tags/lib/tags";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { misfits, type Suggestion } from "@/features/generate/components/conversationLocks";
import { EditDiagnostics, ModelSays, ToolCalls } from "@/features/generate/components/ConversationReply";
import { ProposalChips } from "@/features/generate/components/ProposalChips";
import type { AskKind, Open } from "../lib/describe";
import type { LiveCall } from "../lib/llmApi";
import { STATUS_CLS, STATUS_TIP } from "../lib/termStatus";

/** An answer on its way: what the model has looked up so far. */
export function Working({ calls, refining }: { calls: LiveCall[]; refining: boolean }) {
  return (
    <div role="status" className="space-y-1 text-xs text-muted">
      <div className="flex items-center gap-2"><Loader2 size={13} className="animate-spin text-brand-300" /> {refining ? "Refining…" : "Thinking…"}</div>
      <ToolCalls calls={calls} />
    </div>
  );
}

/** The assistant's suggestion, over the line that refines it: a chip per
 * tag or change, each one the user can leave out, and what to do with the
 * rest. */
export function DescribeSuggestion({ kind, open, form, busy, change, dismiss, apply }: {
  kind: AskKind;
  open: Open;
  form: GenerateForm;
  /** A message refining it is on its way: it holds still. */
  busy: boolean;
  change: (patch: Partial<Open>) => void;
  dismiss: () => void;
  /** `append`: a written prompt after the one there. */
  apply: (append?: boolean) => void;
}) {
  const proposal = open.options[open.option];
  const whole = kind === "write";
  const why = misfits(proposal.changes, open.skipped, open.base, form, [], whole);
  const none = why.every((w, i) => w || open.skipped.includes(i));
  const stale = !whole && why.length > 0 && why.every(Boolean);
  const tone = (c: Suggestion) => {
    const mark = c.field === "Prompt" ? open.marks?.[c.after] : undefined;
    if (!mark || mark.status === "known") return undefined;
    return { cls: STATUS_CLS[mark.status], tip: (mark.from ? `${formatTag(mark.from)}: ` : "") + STATUS_TIP[mark.status] };
  };
  return (
    <div role="group" aria-label="Suggestion" className="space-y-2">
      {open.options.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {open.options.map((_, i) => (
            <Button key={i} size="sm" className="h-7 px-2.5 max-md:h-9" active={open.option === i} aria-pressed={open.option === i} disabled={busy}
              onClick={() => change({ option: i, skipped: [] })}>Option {i + 1}</Button>
          ))}
        </div>
      )}
      <ModelSays calls={proposal.calls} reply={proposal.title || proposal.reply} />
      {stale && <p className="text-xs text-amber-200">The prompt changed. This suggestion is out of date.</p>}
      {!proposal.changes.length && <p className="text-xs text-muted">Nothing to change in this option.</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <ProposalChips changes={proposal.changes} base={open.base} now={form} skipped={open.skipped} disabled={busy} whole={whole} tone={tone}
          toggle={(i) => change({ skipped: open.skipped.includes(i) ? open.skipped.filter((n) => n !== i) : [...open.skipped, i] })} />
        {proposal.dropped.length > 0 && <span className="text-xs text-faint">Skipped · {proposal.dropped.map(formatTag).join(", ")}</span>}
        <div className="ml-auto flex flex-wrap justify-end gap-1">
          <EditDiagnostics lines={proposal.diagnostics} />
          <Button size="sm" variant="ghost" className="max-[359px]:px-2 max-md:h-9" disabled={busy} onClick={dismiss}>Dismiss</Button>
          {whole && form.prompt.trim() && <Button size="sm" className="max-[359px]:px-2 max-md:h-9" disabled={busy || none} onClick={() => apply(true)}>Add</Button>}
          <Button size="sm" variant="primary" className="max-[359px]:px-2 max-md:h-9" disabled={busy || none} onClick={() => apply()}>{!whole ? "Apply" : form.prompt.trim() ? "Replace prompt" : "Use prompt"}</Button>
        </div>
      </div>
    </div>
  );
}

type Folded = { open?: Open; form: GenerateForm; kind: AskKind; asking: boolean; error: boolean; note: boolean };

/** What waits in the folded assistant, in words; "" for nothing. */
export function foldedText({ open, form, kind, asking, error, note }: Folded) {
  if (asking) return "Working";
  if (error) return "No answer";
  if (!open) return note ? "Answered" : "";
  if (kind === "write") return "Prompt ready";
  const n = misfits(open.options[open.option].changes, open.skipped, open.base, form).filter((w) => !w).length;
  return `${n} change${n === 1 ? "" : "s"}`;
}

/** How the folded assistant says what waits in it. */
export function FoldedState(state: Folded) {
  const text = foldedText(state);
  if (state.asking) return <span role="status" className="flex shrink-0 items-center gap-1.5 text-xs text-brand-200"><Loader2 size={13} className="animate-spin" /> {text}</span>;
  if (state.error) return <span role="status" className="shrink-0 text-xs text-red-300">{text}</span>;
  if (!text) return null;
  return (
    <span role="status" className="shrink-0 animate-arrive rounded-full bg-brand-600/30 px-2 py-0.5 text-2xs font-medium text-brand-100">
      {text}
    </span>
  );
}
