/**
 * Reading an LLM check (Feedback): what the adherence bar counts, the
 * verdicts each view lists, the model's name as shown. Pure.
 */
import type { Feedback } from "./llmApi";

/** The adherence bar's parts, in reading order. */
export const PART_IDS = ["tagger", "llm", "partial", "absent"] as const;
export type PartId = (typeof PART_IDS)[number];

/** Contradictory tags marked for removal are not unmet goals. */
export function suggestedRemoval(fb: Feedback, tag: string) {
  return fb.fixes.some((f) => f.where === "positive" && f.op === "remove" && f.tag === tag);
}

/** Each judged miss by verdict (suggested removals apart), and the misses
 * the model would rather see removed. */
export function verdicts(fb: Feedback) {
  const of = (v: string) => fb.missed.filter((m) => m.verdict === v && !suggestedRemoval(fb, m.tag));
  return {
    absent: of("absent"),
    partial: of("partial"),
    found: of("tagger_missed"),
    removals: fb.missed.filter((m) => suggestedRemoval(fb, m.tag)),
  };
}

/** The prompted tags the tagger saw itself, suggested removals aside. */
export const seenTags = (fb: Feedback) => fb.matched.filter((t) => !suggestedRemoval(fb, t));

// Style and mood words (cinematic, chiaroscuro) the LLM leaves unjudged stay
// out of the count: nothing in a picture says yes or no to them.
export function feedbackCounts(fb: Feedback): Record<PartId, number> {
  const { absent, partial, found } = verdicts(fb);
  return { tagger: seenTags(fb).length, llm: found.length, partial: partial.length, absent: absent.length };
}

/** The model's own name, without its provider path (`org/model-7b` reads `model-7b`). */
export const modelName = (model: string) => model.split("/").pop() || model;

/** The model as a legend names it: its first two words (`qwen2.5-vl-7b` reads `qwen2.5 vl`). */
export const shortModel = (model: string) => modelName(model).split("-").slice(0, 2).join(" ");
