import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatTag } from "@/features/tags/lib/tags";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { misfit, type Suggestion } from "@/features/generate/components/conversationLocks";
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
  const off = (c: Suggestion, i: number) => open.skipped.includes(i) || (!whole && !!misfit(c, open.base, form));
  const none = proposal.changes.every(off);
  const stale = !whole && proposal.changes.length > 0 && proposal.changes.every((c) => misfit(c, open.base, form));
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
      <EditDiagnostics lines={proposal.diagnostics} />
      {stale && <p className="text-xs text-amber-200">The prompt changed. This suggestion is out of date.</p>}
      {!proposal.changes.length && <p className="text-xs text-muted">Nothing to change in this option.</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <ProposalChips changes={proposal.changes} base={open.base} now={form} skipped={open.skipped} disabled={busy} whole={whole} tone={tone}
          toggle={(i) => change({ skipped: open.skipped.includes(i) ? open.skipped.filter((n) => n !== i) : [...open.skipped, i] })} />
        {proposal.dropped.length > 0 && <span className="text-xs text-faint">Skipped · {proposal.dropped.map(formatTag).join(", ")}</span>}
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" className="max-md:h-9" disabled={busy} onClick={dismiss}>Dismiss</Button>
          {whole && form.prompt.trim() && <Button size="sm" className="max-md:h-9" disabled={busy || none} onClick={() => apply(true)}>Add</Button>}
          <Button size="sm" variant="primary" className="max-md:h-9" disabled={busy || none} onClick={() => apply()}>{whole ? "Use prompt" : "Apply"}</Button>
        </div>
      </div>
    </div>
  );
}

/** How the folded assistant says what waits in it. */
export function FoldedState({ open, form, kind, asking, error, note }: {
  open?: Open; form: GenerateForm; kind: AskKind; asking: boolean; error: boolean; note: boolean;
}) {
  if (asking) return <span role="status" className="flex shrink-0 items-center gap-1.5 text-xs text-brand-200"><Loader2 size={13} className="animate-spin" /> Working</span>;
  if (error) return <span role="status" className="shrink-0 text-xs text-red-300">No answer</span>;
  const n = open?.options[open.option].changes.filter((c) => kind === "write" || !misfit(c, open.base, form)).length ?? 0;
  const text = open ? kind === "write" ? "Prompt ready" : `${n} change${n === 1 ? "" : "s"}` : note ? "Answered" : "";
  if (!text) return null;
  return (
    <span role="status" className="shrink-0 animate-arrive rounded-full bg-brand-600/30 px-2 py-0.5 text-2xs font-medium text-brand-100">
      {text}
    </span>
  );
}
