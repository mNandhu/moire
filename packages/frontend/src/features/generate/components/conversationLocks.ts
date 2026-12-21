import { termsText, type ToolCall, type Written } from "@/features/llm/lib/llmApi";
import { applyChanges, type Change } from "@/features/llm/lib/promptChanges";
import { setCharacters } from "../lib/composerEdits";
import { MAX_CHARACTERS } from "../lib/generationLimits";
import type { GenerateForm } from "../lib/generateForm";
import { appendPiece, promptTerms } from "../lib/prompt/promptOutline";

export const sections = ["Prompt", "Characters", "Style", "Negative", "Settings", "Extras"] as const;
export type Section = typeof sections[number];
/** What a proposal can change, so what a lock can hold. */
export const lockable: readonly Section[] = ["Prompt", "Characters", "Negative"];
export const tagKey = (s: string) => s.toLowerCase().replace(/_/g, " ").trim();

export type Suggestion = Change & { field: "Prompt" | "Negative" | "Characters"; slot?: number; literal?: boolean };
/** One answer from the model: what it says, what it would change, and what
 * it asked for that no tag list knows. `title` names a written prompt;
 * `images`, library images the model found and means (ids); `calls`, what
 * it looked up on the way. */
export type Proposal = { diagnostics?: string[]; reply: string; title: string; changes: Suggestion[]; dropped: string[]; images: string[]; calls: ToolCall[] };

export function writtenProposal(w: Written): Proposal {
  return {
    reply: w.reply || "",
    images: w.images ?? [],
    calls: w.calls ?? [],
    title: w.title,
    changes: [
      ...w.terms.filter(t => t.status !== "unknown").map(t => ({
        field: "Prompt" as const, before: "", literal: true, after: termsText([t]),
      })),
      ...w.characters.map(after => ({ field: "Characters" as const, before: "", after })),
    ],
    dropped: [...w.dropped, ...w.terms.filter(t => t.status === "unknown").map(t => t.tag)],
  };
}

export function protectedBy(change: Suggestion, locks: string[]) {
  if (locks.includes(change.field)) return change.field;
  const names = [change.before, change.after].flatMap(word => [
    tagKey(word), ...promptTerms(word).map(t => tagKey(t.name)),
  ]);
  return locks.find(key => key.startsWith("tag:") && names.includes(key.slice(4)));
}

export function applyProposal(form: GenerateForm, selected: Suggestion[], locks: string[]) {
  const allowed = selected.filter(c => !protectedBy(c, locks));
  const characters = [...form.characters];
  for (const c of allowed) {
    if (c.field !== "Characters") continue;
    if (c.slot !== undefined) characters[c.slot] = c.after;
    else if (!characters.includes(c.after)) characters.push(c.after);
  }
  const next = {
    ...form,
    prompt: allowed.filter(c => c.literal).reduce((text, c) => appendPiece(text, c.after),
      applyChanges(form.prompt, allowed.filter(c => c.field === "Prompt" && !c.literal))),
    negative: applyChanges(form.negative, allowed.filter(c => c.field === "Negative")),
  };
  return setCharacters(next, [...new Set(characters.filter(Boolean))].slice(0, MAX_CHARACTERS));
}
