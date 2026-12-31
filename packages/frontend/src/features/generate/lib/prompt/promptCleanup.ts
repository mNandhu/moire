/**
 * Tidying a prompt in one go: a tag written twice keeps its first place,
 * however either copy is weighted or grouped (`(masterpiece:1.1), masterpiece`),
 * with the heaviest copy's weight (`smile, (smile:1.3)` is `(smile:1.3)`),
 * and commas with nothing between them, or before the first term, or after
 * the last, go. What promptRepeats leaves alone stays (a LoRA, a side of a
 * prompt edit, a group in an `AND` prompt), as do escaped commas (`\,`).
 * An alias and its tag are one tag written twice (`eyes_closed, closed_eyes`),
 * and the tag's own spelling is the copy kept.
 * A tag another layer sends (a LoRA's words, a character, the Prefix) goes from
 * the Prompt, whatever its weight here, as it does by those layers' own buttons.
 * Pure.
 */
import { removeTerms } from "./promptOutline";
import { topTerms } from "./promptRepeats";
import type { PromptChange } from "./promptChange";
import { formatWeight } from "@/features/tags/lib/tags";

type Term = ReturnType<typeof topTerms>[number];

export type PromptCleanup = { text: string; repeats: number; commas: number; changes: PromptChange[] };

/** Where each `BREAK` / `AND` sits: a repeat across one is on purpose
 * (each chunk or region is read on its own). */
const SPLITS = /\b(?:BREAK|AND)\b/g;

type Span = { start: number; end: number };

/** What the board knows of the prompt's tags: the tag an alias stands for. */
export type Places = Readonly<Record<string, { alias_of?: string }>>;

export const aliasOf = (name: string, places: Places | undefined) => {
  const tag = places?.[name]?.alias_of;
  return tag && tag !== name ? tag : null;
};

/** The prompt's tags written again in the same chunk: the copies to drop,
 * and where the kept one is rewritten to carry a heavier copy's weight. The
 * first place stays; when it sits in a group (whose weight it shares) the
 * heaviest copy stays instead. */
export function repeatedTerms(text: string, places?: Places): { drop: (Span & { why?: string })[]; reweigh: (Span & { text: string })[]; respell: (Span & { text: string })[] } {
  const splits = [...text.matchAll(SPLITS)].map((m) => m.index);
  const chunk = (at: number) => splits.filter((s) => s < at).length;
  const copies = new Map<string, Term[]>();
  for (const t of topTerms(text)) {
    if (!t.key || t.kind !== "tag") continue;
    const k = `${chunk(t.start)}:${aliasOf(t.key, places) ?? t.key}`;
    copies.set(k, [...(copies.get(k) ?? []), t]);
  }
  const drop: (Span & { why?: string })[] = [];
  const reweigh: (Span & { text: string })[] = [];
  // An alias kept, for its weight, over the tag itself: under the tag's name.
  const respell: (Span & { text: string })[] = [];
  const written = (t: Term) => text.slice(t.nameStart, t.nameEnd);
  for (const same of copies.values()) {
    if (same.length < 2) continue;
    // In the order written, but for aliases, after the tag's own spelling.
    const [first, ...rest] = [...same.filter((t) => !aliasOf(t.key!, places)), ...same.filter((t) => aliasOf(t.key!, places))];
    const out = (kept: Term, gone: Term[]) =>
      drop.push(...gone.map(({ start, end, key }) => ({ start, end, ...(key !== kept.key && { why: `same as ${written(kept)}` }) })));
    const heaviest = rest.reduce((a, b) => (b.weight > a.weight ? b : a));
    if (heaviest.weight <= first.weight) out(first, rest);
    else if (first.grouped) {
      out(heaviest, [first, ...rest.filter((t) => t !== heaviest)]);
      if (aliasOf(heaviest.key!, places) && !aliasOf(first.key!, places)) {
        const { start, end, nameStart, nameEnd } = heaviest;
        respell.push({ start, end, text: text.slice(start, nameStart) + written(first) + text.slice(nameEnd, end) });
      }
    }
    else {
      out(first, rest);
      reweigh.push({ start: first.start, end: first.end, text: `(${written(first)}:${formatWeight(heaviest.weight)})` });
    }
  }
  return { drop, reweigh, respell };
}

/** Who else sends a tag, as said beside it. */
export const alsoIn = (who: readonly string[]) => `also in ${who.join(", ")}`;

/** The prompt's tags in `sent`, each with who else sends it. None in a prompt
 * split by `BREAK` or `AND`: said again there, it is for its own part. */
function sentTerms(text: string, sent: ReadonlyMap<string, readonly string[]> | undefined, places?: Places): (Span & { why: string })[] {
  if (!sent?.size || text.search(SPLITS) >= 0) return [];
  return topTerms(text).flatMap((t) => {
    const who = t.key && t.kind === "tag" ? sent.get(aliasOf(t.key, places) ?? t.key) : undefined;
    return who ? [{ start: t.start, end: t.end, why: alsoIn(who) }] : [];
  });
}

// A comma that isn't escaped.
const COMMA = String.raw`(?<!\\),`;
const DOUBLED = new RegExp(String.raw`${COMMA}(?:[ \t]*${COMMA})+`, "g");
const LEADING = new RegExp(String.raw`^[ \t]*(?:${COMMA}[ \t]*)+`);
const BEFORE = new RegExp(String.raw`[ \t]+(?=${COMMA})`, "g");
const ENDS_IN_COMMA = new RegExp(String.raw`${COMMA}\s*$`);

/** `text` with its stray commas gone, and how many went. */
function tidyCommas(text: string): { text: string; commas: number } {
  const count = (s: string) => (s.match(new RegExp(COMMA, "g")) ?? []).length;
  const out: string[] = [];
  // The last line with something on it, kept: a line's leading comma is its
  // separator from that one, unless there is none or it ends in its own.
  let last = "";
  for (const line of text.split("\n")) {
    let l = line.replace(DOUBLED, ",").replace(BEFORE, "");
    if (!last.trim() || ENDS_IN_COMMA.test(last)) l = l.replace(LEADING, "");
    // A line left with nothing on it but its commas goes with them.
    if (l.trim() === "" && line.trim() !== "") continue;
    out.push(l);
    if (l.trim()) last = l;
  }
  let next = out.join("\n");
  // Commas after the last term, with the space around them.
  const core = next.trimEnd();
  let cut = core;
  while (ENDS_IN_COMMA.test(cut)) cut = cut.replace(ENDS_IN_COMMA, "").trimEnd();
  if (cut !== core) next = cut;
  return { text: next, commas: count(text) - count(next) };
}

/** `text` tidied, with what changed; the same text when nothing would. `sent`:
 * the tags other layers send, with their names. */
export function cleanPrompt(written: string, places?: Places, sent?: ReadonlyMap<string, readonly string[]>): PromptCleanup {
  const elsewhere = sentTerms(written, sent, places);
  const text = elsewhere.length ? removeTerms(written, elsewhere) : written;
  // The kept copies take their weight first (from the end, so the earlier
  // offsets hold); read again, nothing is heavier than its first place.
  let weighed = text;
  const changes: PromptChange[] = [];
  const gone = elsewhere.map((t) => ({ from: written.slice(t.start, t.end), why: t.why }));
  const kept = repeatedTerms(text, places);
  for (const r of [...kept.reweigh, ...kept.respell].sort((a, b) => b.start - a.start)) {
    changes.unshift({ from: text.slice(r.start, r.end), to: r.text });
    weighed = weighed.slice(0, r.start) + r.text + weighed.slice(r.end);
  }
  const repeats = repeatedTerms(weighed, places).drop;
  changes.push(...[...repeats].sort((a, b) => a.start - b.start).map((r) => ({ from: weighed.slice(r.start, r.end), ...(r.why && { why: r.why }) })));
  const deduped = repeats.length ? removeTerms(weighed, repeats) : weighed;
  // removeTerms takes each term's own separator, so what's left over is
  // the writer's own strays.
  const { text: tidied, commas } = tidyCommas(deduped);
  return tidied === written ? { text: written, repeats: 0, commas: 0, changes: [] }
    : { text: tidied, repeats: gone.length + repeats.length, commas, changes: [...gone, ...changes] };
}

/** What a cleanup would do, in a few words; null when there's nothing. */
export function cleanupWords(c: Omit<PromptCleanup, "changes">, changed: boolean): string | null {
  if (!changed) return null;
  const parts = [
    c.repeats && `${c.repeats} repeated ${c.repeats === 1 ? "tag" : "tags"}`,
    c.commas && `${c.commas} stray ${c.commas === 1 ? "comma" : "commas"}`,
  ].filter(Boolean);
  if (parts.length) return `Remove ${parts.join(" and ")}`;
  return "Tidy the commas";
}
