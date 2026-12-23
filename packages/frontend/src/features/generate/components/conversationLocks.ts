import { termsText, type ToolCall, type Written } from "@/features/llm/lib/llmApi";
import { applyChanges, copiesChange, namedBy, weighted, type Change } from "@/features/llm/lib/promptChanges";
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
 * removes is `gone`, or there once `more` since; what it adds is `there`
 * already; the user `changed` the weight it sets; or the cast is `full`. */
export type Misfit = "gone" | "more" | "there" | "changed" | "full";

const wordsOf = (text: string) => promptTerms(text).filter(t => t.kind !== "noise");

/** Why each of `changes`, proposed for the draft `base`, doesn't fit it as
 * it is `now`; null for one that does. The free character slots go to the
 * additions taken (not `skipped`, nor held by a lock), in order; one left
 * out can be taken instead while there is any. `whole`: a new prompt, whose
 * words always fit. Pure. */
export function misfits(changes: Suggestion[], skipped: number[], base: GenerateForm, now: GenerateForm, locks: string[] = [], whole = false): (Misfit | null)[] {
  const alone = changes.map(c => whole ? null : misfit(c, base, now));
  const taken = (i: number) => !alone[i] && !skipped.includes(i) && !protectedBy(changes[i], locks);
  const inCast = changes.map(c => c.field === "Characters");
  const room = MAX_CHARACTERS - now.characters.length + changes.filter((c, i) => inCast[i] && !c.after && taken(i)).length;
  let left = room;
  return changes.map((c, i) => {
    if (alone[i] || !inCast[i] || c.before || now.characters.includes(c.after)) return alone[i];
    return (taken(i) ? left-- : room) > 0 ? null : "full";
  });
}

/** `misfits` for one change by itself. Only what the change itself touches
 * counts: a prefix, a preset, a style, settings or other tags never stop it. */
function misfit(change: Suggestion, base: GenerateForm, now: GenerateForm): Misfit | null {
  const { field, before, after } = change;
  if (field === "Characters") {
    if (before && !now.characters.includes(before)) return "gone";
    if (after && now.characters.includes(after)) return "there";
    return null;
  }
  const own = (f: GenerateForm) => field === "Prompt" ? f.prompt : f.negative;
  const old = weighted(before), next = weighted(after);
  const many = copiesChange(change);
  const name = many?.name ?? old?.name ?? namedBy(before);
  const find = (f: GenerateForm) => wordsOf(own(f)).filter(t => !t.inEdit && t.name === name);
  if (before) {
    const there = find(now), then = find(base);
    if (!there.length) return "gone";
    // The user's own, added beside it: it isn't this change's to take.
    if (then.length && there.length > then.length) return "more";
    if (many) return there.length === then.length ? null : "changed";
    if (old || next) {
      // There more than once, the one at the weight the change names.
      const at = (tags: typeof there) => tags.length > 1 ? tags.find(t => (t.weight ?? 1) === (old?.weight ?? 1)) : tags[0];
      const mine = at(there);
      if (!mine || (mine.weight ?? 1) !== (at(then)?.weight ?? 1)) return "changed";
    }
  }
  const added = after ? promptTerms(after).filter(t => t.kind !== "noise").map(t => t.name) : [];
  if (!added.length || (before && added.every(n => n === name))) return null;
  const has = new Set(promptTerms(field === "Prompt" ? now.prompt : fullNegative(now)).map(t => t.name));
  return added.every(n => has.has(n)) ? "there" : null;
}

/** `proposal` with only the changes that still fit (or a lock holds), and
 * which of those are unticked: what Apply takes and the turn records. Pure. */
export function fitting(proposal: Proposal, skipped: number[], base: GenerateForm, now: GenerateForm, locks: string[] = [], whole = false) {
  const why = misfits(proposal.changes, skipped, base, now, locks, whole);
  const kept = proposal.changes.flatMap((c, i) => !protectedBy(c, locks) && why[i] ? [] : [{ c, off: skipped.includes(i) }]);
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
  const words = allowed.filter(c => c.field === "Prompt");
  const next = {
    ...form,
    // Added in their order, a written prompt's own words among them.
    prompt: words.filter(c => !c.before).reduce((text, c) => c.literal ? appendPiece(text, c.after) : applyChanges(text, [c]),
      applyChanges(form.prompt, words.filter(c => c.before))),
    negative: applyChanges(form.negative, allowed.filter(c => c.field === "Negative")),
  };
  // No cut to the limit here: what is taken was counted (`misfits`).
  return setCharacters(next, [...new Set(characters.filter(Boolean))]);
}
