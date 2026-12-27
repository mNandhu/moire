/** What the server takes in one request, and the aspects a note or a verdict
 * can be about: equal to the backend's (tests/test_mirrored_vocab.py reads
 * this file). */

/** A verdict's are the first six: the rest are for notes. */
export const FACETS = ["light", "framing", "texture", "colour", "proportions", "mood", "subject", "other"] as const;
export const VERDICT_FACETS = FACETS.slice(0, 6);

/** The longest note. */
export const MEMORY_TEXT_MAX = 500;
/** The most items a brief's list holds, and the most verdicts sent. */
export const BRIEF_ITEMS_MAX = 12;
export const BRIEF_VERDICTS_MAX = 8;
/** The longest message. */
export const MESSAGE_MAX = 1000;
/** The most a request's conversation takes. */
export const CONTEXT_MAX = 16000;
/** The longest baseline prompt. */
export const BASELINE_PROMPT_MAX = 4000;
/** The longest prompt checkpoints are compared on. */
export const ADVICE_PROMPT_MAX = 16000;
