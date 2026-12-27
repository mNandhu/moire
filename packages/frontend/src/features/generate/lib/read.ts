/** Reading back what was saved (a thread, a trial): each gives what is there
 * when it is of the right kind, so what is malformed is dropped. Pure. */

type Raw = Record<string, unknown>;
export const isRaw = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);
/** Its first `max` characters; none when blank. */
export const str = (x: unknown, max: number) => typeof x === "string" && x.trim() ? x.slice(0, max) : undefined;
export const num = (x: unknown) => typeof x === "number" && Number.isFinite(x) ? x : null;
