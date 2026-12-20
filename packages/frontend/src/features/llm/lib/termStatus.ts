import type { Term } from "./llmApi";

/** How a written term reads by whether the model knows it. */
export const STATUS_CLS: Record<Term["status"], string> = {
  known: "text-neutral-100",
  library: "text-amber-200",
  fixed: "text-sky-200",
  unknown: "text-red-300 line-through decoration-red-400/60",
};

/** Why a term not plainly known reads as it does. */
export const STATUS_TIP: Record<Exclude<Term["status"], "known">, string> = {
  library: "Only your prompts use this; the model may not know it",
  fixed: "Read as a real tag",
  unknown: "Not a tag the model knows; left out",
};
