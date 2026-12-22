import { termsText, type ToolCall, type Written } from "@/features/llm/lib/llmApi";
import { applyChanges, weighted, type Change } from "@/features/llm/lib/promptChanges";
import { setCharacters } from "../lib/composerEdits";
import { MAX_CHARACTERS } from "../lib/generationLimits";
import { fullNegative, type GenerateForm } from "../lib/generateForm";
import { appendPiece, promptTerms } from "../lib/prompt/promptOutline";

export const sections = ["Prompt", "Characters", "Style", "Negative", "Settings", "Extras"] as const;
export type Section = typeof sections[number];
/** What a proposal can change, so what a lock can hold. */
export const lockable: readonly Section[] = ["Prompt", "Characters", "Negative"];
export const tagKey = (s: string) => s.toLowerCase().replace(/_/g, " ").trim();

export type Suggestion = Change & { field: "Prompt" | "Negative" | "Characters"; literal?: boolean };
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

/** Why a change can't go into the draft any more: what it replaces or
 * removes is `gone`, what it adds is `there` already, the user `changed` the
 * weight it sets, or the cast is `full`. */
export type Misfit = "gone" | "there" | "changed" | "full";

const tagsOf = (text: string) => promptTerms(text).filter(t => t.kind === "tag");

/** Whether `change`, proposed for the draft `base`, still fits it as it is
 * `now`; null when it does. Only what the change itself touches counts: a
 * prefix, a preset, a style, settings or other tags never stop it. Pure. */
export function misfit(change: Suggestion, base: GenerateForm, now: GenerateForm): Misfit | null {
  const { field, before, after } = change;
  if (field === "Characters") {
    if (before && !now.characters.includes(before)) return "gone";
    if (after && now.characters.includes(after)) return "there";
    return !before && now.characters.length >= MAX_CHARACTERS ? "full" : null;
  }
  const own = (f: GenerateForm) => field === "Prompt" ? f.prompt : f.negative;
  const old = weighted(before), next = weighted(after);
  const name = old?.name ?? before;
  const find = (f: GenerateForm) => tagsOf(own(f)).find(t => !t.inEdit && t.name === name);
  if (before) {
    const term = find(now);
    if (!term) return "gone";
    if ((old || next) && (term.weight ?? 1) !== (find(base)?.weight ?? 1)) return "changed";
  }
  const added = after ? promptTerms(after).filter(t => t.kind !== "noise").map(t => t.name) : [];
  if (!added.length || (before && added.every(n => n === name))) return null;
  const has = new Set(promptTerms(field === "Prompt" ? now.prompt : fullNegative(now)).map(t => t.name));
  return added.every(n => has.has(n)) ? "there" : null;
}

/** `proposal` with only the changes that still fit (or a lock holds), and
 * which of those are unticked: what Apply takes and the turn records. Pure. */
export function fitting(proposal: Proposal, skipped: number[], base: GenerateForm, now: GenerateForm, locks: string[] = []) {
  const kept = proposal.changes.flatMap((c, i) => !protectedBy(c, locks) && misfit(c, base, now) ? [] : [{ c, off: skipped.includes(i) }]);
  return {
    proposal: { ...proposal, changes: kept.map(k => k.c) },
    skipped: kept.flatMap((k, i) => k.off ? [i] : []),
  };
}

export function applyProposal(form: GenerateForm, selected: Suggestion[], locks: string[]) {
  const allowed = selected.filter(c => !protectedBy(c, locks));
  const characters = [...form.characters];
  for (const c of allowed) {
    if (c.field !== "Characters") continue;
    // By name, not place: the user may have changed the cast since.
    const at = c.before ? characters.indexOf(c.before) : -1;
    if (at >= 0) characters[at] = c.after;
    else if (!c.before && !characters.includes(c.after)) characters.push(c.after);
  }
  const next = {
    ...form,
    prompt: allowed.filter(c => c.literal).reduce((text, c) => appendPiece(text, c.after),
      applyChanges(form.prompt, allowed.filter(c => c.field === "Prompt" && !c.literal))),
    negative: applyChanges(form.negative, allowed.filter(c => c.field === "Negative")),
  };
  return setCharacters(next, [...new Set(characters.filter(Boolean))].slice(0, MAX_CHARACTERS));
}
