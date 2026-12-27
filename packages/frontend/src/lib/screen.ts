/** A phone's width: below Tailwind's `md`. */
export const PHONE = "(max-width: 767px)";
/** Below `sm`, where the image view and the tag board turn to their phone
 * layouts (their classes go by it too). */
export const SMALL = "(max-width: 639px)";
/** Under a finger (or on a phone's width): targets at least 40px. */
export const TOUCH = `(pointer: coarse), ${PHONE}`;
