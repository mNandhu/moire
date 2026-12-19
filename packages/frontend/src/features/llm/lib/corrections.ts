import { appendTag, promptTerms, removeTerms } from "@/features/generate/lib/prompt/promptOutline";
import { bumpWeight } from "@/features/generate/lib/prompt/promptEdit";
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
