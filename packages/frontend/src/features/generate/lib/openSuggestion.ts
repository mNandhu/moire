/**
 * A message sent over a suggestion not applied yet, in Manual and in
 * Conversation: the draft goes to the model as the suggestion would make it,
 * with what the suggestion changed as data, and the answer comes back as the
 * whole suggestion for the draft as it is. Pure.
 */
import { applyProposal, fitting, protectedBy, type Proposal, type Suggestion } from "../components/conversationLocks";
import { selectedChanges, toProposals, type Pending } from "../components/conversationState";
import type { EditVariant } from "@/features/llm/lib/llmApi";
import { editContext } from "@/features/llm/lib/promptChanges";
import { fullNegative, type GenerateForm } from "./generateForm";
import { CHARACTER_KEY, type BoardLayer } from "./promptBoard";
import { promptTerms } from "./prompt/promptOutline";

/** What of a suggestion is on, and what the user turned off. */
export type OpenSuggestion = { on: Suggestion[]; off: Suggestion[] };

/** `pending` as the user left it, for the draft as it is `now`: without what
 * they applied, undid or edited by hand since, or hold with a lock. */
export function openSuggestion(pending: Pick<Pending, "options" | "option" | "skipped" | "base">, now: GenerateForm, locks: string[] = []): OpenSuggestion {
  const { proposal, skipped } = fitting(pending.options[pending.option], pending.skipped, pending.base, now, locks);
  return {
    on: selectedChanges(proposal, skipped, locks),
    off: proposal.changes.filter((c, i) => skipped.includes(i) && !protectedBy(c, locks)),
  };
}

const plain = ({ field, before, after }: Suggestion) => ({ field, before, after });

/** What an edit of the draft `form` sends of it, `open` taken into it. */
export function editRequest(form: GenerateForm, board: BoardLayer[], open?: OpenSuggestion) {
  const recipe = (f: GenerateForm) => {
    // A character the suggestion takes out brings nothing any more.
    const there = board.filter(l => !l.key.startsWith(CHARACTER_KEY) || f.characters.includes(l.key.slice(CHARACTER_KEY.length)));
    const { layers, ...prompt } = editContext(f.prompt, there);
    return {
      layers,
      own: { ...prompt, characters: f.characters, negative: f.negative, negative_tags: promptTerms(fullNegative(f)).filter(t => t.kind === "tag").map(t => t.name) },
    };
  };
  const { layers, own } = recipe(open ? applyProposal(form, open.on, []) : form);
  return {
    ...own, layers,
    ...(open ? { open_suggestion: { on: open.on.map(plain), off: open.off.map(plain), draft: recipe(form).own } } : {}),
  };
}

/** What an answer proposing nothing made of the suggestion it was sent
 * over, when that closes it: refined to nothing, or dropped. */
export const closedBy = (variants: Pick<EditVariant, "outcome">[]) => variants.map(v => v.outcome).find(o => o && o !== "reply");

/** An edit's answers as proposals for the draft `form`. What `open` had stays
 * as it was, a written prompt's words as they were written. */
export function editProposals(variants: EditVariant[], form: GenerateForm, open?: OpenSuggestion): Proposal[] {
  return toProposals(variants, form.characters).map(p => ({
    ...p,
    changes: p.changes.map(c => open?.on.find(o => o.field === c.field && o.before === c.before && o.after === c.after) ?? c),
  }));
}
