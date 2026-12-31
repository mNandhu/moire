/** Generation limits, equal to the backend's services/generate/limits.py
 *  (tests/test_mirrored_vocab.py keeps the two in step). */
export const STEPS_RANGE = [1, 200] as const;
export const CFG_RANGE = [0, 30] as const;
/** ComfyUI's count: -1 the text encoder's last layer; 0 the model's own. */
export const CLIP_SKIP_RANGE = [-24, 0] as const;
/** As many characters as one prompt takes (the backend keeps this many). */
export const MAX_CHARACTERS = 8;
/** ComfyUI's seed widgets take an unsigned 64-bit value; stay well inside it. */
export const SEED_MAX = 2 ** 50;
/** The most images ComfyUI makes at once in one request. */
export const PER_REQUEST_MAX = 64;
