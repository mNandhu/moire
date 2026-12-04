/**
 * The viewer's prompt text cut into runs: plain, lit (a pointed-at
 * character's identity tag) and hidden (a word the sensitivity filter hides).
 * Hidden ranges come from the server, which read the prompt with the source's
 * own escapes; they are applied as given, never re-derived here. Pure.
 */
import { promptSegments } from "./identityHighlight";

export type PromptRun = {
  text: string;
  /** Offset of the run in the prompt. */
  start: number;
  kind: "plain" | "lit" | "hidden";
  /** A hidden run's word: the start of its range, which a reveal is kept by. */
  word?: number;
};

/**
 * `text` cut into runs. `hidden` ranges (`[start, end]`, string indices) win
 * over an identity match. Joined, the runs are `text` again. Ranges past the
 * text, empty or overlapping are clamped and merged rather than trusted.
 */
export function promptRuns(
  text: string,
  identity: ReadonlySet<string> | null,
  hidden: readonly (readonly number[])[] | null | undefined,
): PromptRun[] {
  const base: PromptRun[] = [];
  let at = 0;
  for (const s of identity ? promptSegments(text, identity) : [{ text, hit: false }]) {
    if (s.text) base.push({ text: s.text, start: at, kind: s.hit ? "lit" : "plain" });
    at += s.text.length;
  }
  const ranges = mergeRanges(hidden ?? [], text.length);
  if (!ranges.length) return base;

  const out: PromptRun[] = [];
  for (const run of base) {
    let pos = run.start;
    const end = run.start + run.text.length;
    for (const [a, b] of ranges) {
      if (b <= pos || a >= end) continue;
      if (a > pos) out.push({ text: text.slice(pos, a), start: pos, kind: run.kind });
      const from = Math.max(a, pos);
      const to = Math.min(b, end);
      // A hidden word an identity edge cuts in two stays one run.
      const prev = out[out.length - 1];
      if (prev?.word === a) prev.text += text.slice(from, to);
      else out.push({ text: text.slice(from, to), start: from, kind: "hidden", word: a });
      pos = to;
    }
    if (pos < end) out.push({ text: text.slice(pos, end), start: pos, kind: run.kind });
  }
  return out;
}

function mergeRanges(ranges: readonly (readonly number[])[], length: number): [number, number][] {
  const clean = ranges
    .map(([a, b]) => [Math.max(0, a ?? 0), Math.min(length, b ?? 0)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of clean) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([...r]);
  }
  return out;
}

const FILLER = "nemoarsuvcxz";

/**
 * A stand-in for a hidden word, drawn blurred in its place: the same length
 * and shape (spaces and punctuation kept) but none of its letters, so the
 * word is not in the page for Find, a selection or a screen reader to pick up.
 */
export function maskWord(word: string): string {
  let i = 0;
  const fill = () => FILLER[i++ % FILLER.length];
  // A tag of punctuation only (^_^) has no letters to swap: swap the marks.
  return /[\p{L}\p{N}]/u.test(word) ? word.replace(/[\p{L}\p{N}]/gu, fill) : word.replace(/\S/gu, fill);
}
