import { appendTag, promptTerms, removeTerms } from "@/features/generate/lib/prompt/promptOutline";
import { bumpWeight } from "@/features/generate/lib/prompt/promptEdit";
import type { GenerateForm, RemixFix } from "@/features/generate/lib/generateForm";
import type { Feedback } from "./llmApi";

export type Fix = Feedback["fixes"][number];

/** Restrict fixes to the editable field. Recipes, presets and schedules stay intact. */
export function correction(text: string, fix: Fix, inherited: Set<string>) {
  const { tag, op } = fix;
  if (fix.status === "unknown" || !tag || tag.includes(",") || inherited.has(tag)) return null;
  const terms = promptTerms(text).filter((t) => t.name === tag);
  if (op === "add") {
    if (terms.length) return null;
    return { next: appendTag(text, tag), before: "", after: tag };
  }
  const term = terms[0];
  if (terms.length !== 1 || term.kind !== "tag" || term.inEdit) return null;
  const before = text.slice(term.start, term.end);
  if (op === "remove") return { next: removeTerms(text, [term]), before, after: "" };
  if (op !== "weight_up" && op !== "weight_down") return null;
  const result = bumpWeight(text, term.nameStart, term.nameEnd, op === "weight_up" ? 0.1 : -0.1);
  if (!result || result.text === text) return null;
  const updated = promptTerms(result.text).find((t) => t.name === tag);
  if (!updated) return null;
  return { next: result.text, before, after: result.text.slice(updated.start, updated.end) };
}

/** `tag` as `text` writes it, weight and all; undefined where it doesn't. */
export function termText(text: string, tag: string) {
  const term = promptTerms(text).find((t) => t.name === tag);
  return term && text.slice(term.start, term.end);
}

/** `form` with each fix applied to its field, where it applies cleanly (a
 * fix on a tag that comes from a preset or a block, or isn't there to
 * change, is left out). Pure. */
export function applyFixes(form: GenerateForm, fixes: Fix[]): { form: GenerateForm; applied: RemixFix[]; skipped: Fix[] } {
  let next = form;
  const applied: RemixFix[] = [];
  const skipped: Fix[] = [];
  for (const fix of fixes) {
    const field = fix.where === "negative" ? "negative" : "prompt";
    const edit = correction(next[field], fix, new Set());
    if (!edit) {
      skipped.push(fix);
      continue;
    }
    next = { ...next, [field]: edit.next };
    applied.push({ tag: fix.tag, op: fix.op, where: fix.where });
  }
  return { form: next.remix && applied.length ? { ...next, remix: { ...next.remix, fixes: applied } } : next, applied, skipped };
}

/** Whether a fix tried in a remix took in one of its outputs. An add or a
 * stronger weight took if the tag is in the picture: the tagger saw it, or
 * the output's LLM check found it. A removal or a weaker weight took if the
 * tagger didn't see it (once unprompted, the LLM isn't asked about it). In
 * the negative, the other way round. `null`: nothing says. Pure. */
export function fixOutcome(fix: RemixFix, aiTags: ReadonlySet<string>, fb: Feedback | null | undefined): boolean | null {
  const seen = aiTags.has(fix.tag);
  const wantThere = (fix.where === "positive") === (fix.op === "add" || fix.op === "weight_up");
  if (!wantThere) return !seen;
  if (seen || fb?.matched.includes(fix.tag)) return true;
  const verdict = fb?.missed.find((m) => m.tag === fix.tag)?.verdict;
  if (verdict === "tagger_missed") return true;
  if (verdict === "absent") return false;
  return null;
}
