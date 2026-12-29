import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import type { TakePart } from "../lib/takeRecipe";
import { EditDiagnostics, ModelSays } from "./ConversationReply";
import { weightChange } from "@/features/llm/lib/promptChanges";
import { ConversationLibrary } from "./ConversationLibrary";
import { ProposalChips } from "./ProposalChips";
import { misfits, type Suggestion } from "../lib/conversationLocks";
import type { GenerateForm } from "../lib/generateForm";
import type { Pending } from "../lib/conversationState";

function describeSelection(selected: Suggestion[]) {
  if (!selected.length) return "No changes selected.";
  if (selected.length === 1) {
    const { field, before, after } = selected[0];
    const action = weightChange(selected[0]) ?? (!before ? `Add “${after}”` : !after ? `Remove “${before}”` : `Replace “${before}” with “${after}”`);
    return `${field} · ${action}`;
  }
  const add = selected.filter(c => !c.before).length;
  const remove = selected.filter(c => !c.after).length;
  const weigh = selected.filter(weightChange).length;
  const replace = selected.length - add - remove - weigh;
  return [add && `Add ${add}`, remove && `Remove ${remove}`, replace && `Replace ${replace}`, weigh && `Reweigh ${weigh}`].filter(Boolean).join(" · ");
}

/** The model's proposal waiting on the user: its words, Option N between
 * drafts, a chip per change (untick to leave one out; one that is locked or
 * no longer fits the recipe is held), then Retry, Dismiss and Apply.
 * `busy`: a turn is on its way (a message refining it), so it holds still. */
export function ConversationProposal({ pending, locks, selected, form, busy, advice, setPending, takeLibrary, retry, finish }: {
  pending: Pending;
  locks: string[];
  /** The changes Apply takes. */
  selected: Suggestion[];
  /** The recipe as it is now. */
  form: GenerateForm;
  busy: boolean;
  /** The checkpoints compared for the answer, under its words. */
  advice?: ReactNode;
  setPending: (pending: Pending) => void;
  takeLibrary: (id: string, parts: readonly TakePart[]) => void;
  retry: () => void;
  finish: (apply: boolean) => void;
}) {
  const proposal = pending.options[pending.option];
  // Nothing of it fits the recipe any more.
  const stale = proposal.changes.length > 0 && misfits(proposal.changes, pending.skipped, pending.base, form, locks).every(Boolean);
  const toggle = (i: number) => setPending({
    ...pending, skipped: pending.skipped.includes(i) ? pending.skipped.filter(n => n !== i) : [...pending.skipped, i],
  });
  return (
    <div className="space-y-2 py-1">
      {/* The server already took out of the reply what didn't survive its
          checks (replies.py `reconciled`); the chips say what Apply takes. */}
      <ModelSays calls={proposal.calls} reply={proposal.reply || describeSelection(selected)} />
      {advice}
      {stale && <p className="pl-6 text-xs text-amber-200">The recipe changed. This suggestion is out of date.</p>}
      {proposal.images.length > 0 && <ConversationLibrary ids={proposal.images} take={busy ? undefined : takeLibrary} />}
      <div className="flex flex-wrap items-center gap-2">
        {pending.options.length > 1 && pending.options.map((_, i) => (
          <Button key={i} size="sm" active={pending.option === i} disabled={busy}
            onClick={() => setPending({ ...pending, option: i, skipped: [] })}>Option {i + 1}</Button>
        ))}
        <div className="contents">
          <ProposalChips changes={proposal.changes} base={pending.base} now={form} locks={locks}
            skipped={pending.skipped} disabled={busy} toggle={toggle} />
        </div>
        {proposal.dropped.length > 0 && <p className="text-xs text-muted">Skipped · {proposal.dropped.join(", ")}</p>}
        {!proposal.changes.length && <p className="text-muted">Nothing to change in this option.</p>}
        <div className="ml-auto flex gap-1">
          <EditDiagnostics lines={proposal.diagnostics} />
          <Button size="sm" variant="ghost" aria-label="Retry" disabled={busy} onClick={retry}>
            <RotateCcw size={13} />
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => finish(false)}>Dismiss</Button>
          <Tooltip content={stale ? "The recipe changed. Dismiss and ask again to use the current recipe." : undefined}>
            <Button size="sm" disabled={busy || !selected.length} onClick={() => finish(true)}>Apply changes</Button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
