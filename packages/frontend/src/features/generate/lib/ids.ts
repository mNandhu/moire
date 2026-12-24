/** Ids and hashes that mean the same on every device a conversation is open on. */

const SPAN = 2 ** 20;

/** A number no other device gives at the same time: the second it was made
 * and a random part, after every one in `used` so ids stay in the order
 * they were given. */
export function newId(used: readonly number[]): number {
  const top = used.reduce((a, b) => Math.max(a, b), 0);
  return Math.max(Math.floor(Date.now() / 1000) * SPAN, top + 1) + Math.floor(Math.random() * SPAN);
}

/** The second encoded in an id. For placing a recovered run near its turns. */
export function idSecond(id: number): number {
  return Math.floor(id / SPAN);
}

/** `x` without `keys`. */
export function omit<T extends object, K extends keyof T>(x: T, ...keys: K[]): Omit<T, K> {
  const out = { ...x };
  for (const k of keys) delete out[k];
  return out;
}

/** JSON with its keys in order and nothing undefined: equal content reads
 * the same whoever wrote it. Pure. */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return "[" + x.map(v => v === undefined ? "null" : canonical(v)).join(",") + "]";
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    return "{" + Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
  }
  return JSON.stringify(x) ?? "null";
}

/** A 53-bit hash of `text` (cyrb53): for telling content apart, not for secrets. Pure. */
export function hashNumber(text: string): number {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}
export const hashOf = (x: unknown): string => hashNumber(canonical(x)).toString(36);
