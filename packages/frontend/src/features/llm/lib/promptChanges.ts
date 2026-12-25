import { appendPiece, appendTag, promptTerms, promptWord, removeTerms, replaceName, type PromptTerm } from "@/features/generate/lib/prompt/promptOutline";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";

/** One edit: tag names, `before` empty for an addition and `after` for a
 * removal. A weight (`(fog:1.1)`) on either side sets the tag's weight to
 * `after`'s, 1 when it has none; without one, a swap keeps the old weight. */
export type Change = { before: string; after: string };

/** The layers beside the prompt as the model reads them, a line each: a
 * character's look, then what they wear. Pure. */
export function layersText(layers: readonly BoardLayer[]): string {
  // A label ends at its first colon.
  const line = (label: string, held: string) => `${label.replace(/[\s:]+/g, " ").trim()}: ${held}`;
  return layers.flatMap((l) => {
    if (l.text != null) return [line(l.label, l.text)];
    // Two of one name are told apart by their tags.
    const who = layers.some((x) => x !== l && x.text == null && x.label === l.label) && l.tags?.[0] ? `${l.label} (${l.tags[0].tag})` : l.label;
    const on = l.tags?.filter((t) => !t.dropped) ?? [];
    const names = (worn: boolean) => on.filter((t) => !!t.worn === worn).map((t) => t.tag).join(", ");
    return [line(who, names(false)), ...(names(true) ? [line(`${who} outfit${l.outfit ? ` (${l.outfit})` : ""}`, names(true))] : [])];
  }).join("\n");
}

export function editContext(current: string, layers: BoardLayer[]) {
  const tags = promptTerms(current).filter((t) => t.kind === "tag" && !t.inEdit).map((t) => t.name);
  return {
    current,
    tags,
    layers: layersText(layers),
  };
}

/** A change's side that carries a weight, read as the prompt would be. */
export function weighted(side: string) {
  const [term, more] = /^\(.+:-?\d*\.?\d+\)$/.test(side) ? promptTerms(side) : [];
  return term?.kind === "tag" && !more ? { name: term.name, weight: term.weight ?? 1 } : undefined;
}
/** The term a change's `before` names: free text as the prompt names it. */
export function namedBy(before: string) {
  const [term, more] = promptTerms(before);
  return term?.kind === "prose" && !more ? term.name : before;
}

/** Whether a side names one tag more than once ("fog, (fog:1.2)"). */
const repeats = (terms: PromptTerm[]) => terms.length > 1 && terms.every((t) => t.kind === "tag" && t.name === terms[0].name);

/** A change of how often one tag is there: its name, and what each copy
 * comes out at. */
export function copiesChange({ before, after }: Change) {
  if (!before || !after) return undefined;
  const old = promptTerms(before), now = promptTerms(after);
  if (!repeats(old) && !repeats(now)) return undefined;
  return old[0]?.name && old[0].name === now[0]?.name ? { name: old[0].name, to: now } : undefined;
}

/** In a group (`grouped`) a weight of 1 is written out: the group's would count. */
const pieceOf = (name: string, weight: number, grouped = false) => weight === 1 && !grouped ? promptWord(name) : `(${promptWord(name)}:${weight})`;

/** A change of one tag's weight alone, as a chip says it: `fog 1.0 → 1.1`. */
export function weightChange({ before, after }: Change) {
  const old = weighted(before), now = weighted(after);
  const name = old?.name ?? before;
  if (!(old || now) || !before || !after || name !== (now?.name ?? after)) return undefined;
  const say = (w = 1) => Number.isInteger(w) ? w.toFixed(1) : String(w);
  return `${name} ${say(old?.weight)} → ${say(now?.weight)}`;
}

export function applyChanges(current: string, changes: Change[]) {
  let result = current;
  const removals = new Set<string>();
  for (const { before, after } of changes) {
    if (!before) continue;
    if (!after) {
      removals.add(namedBy(before));
      continue;
    }
    const many = copiesChange({ before, after });
    if (many) {
      const find = (text: string) => promptTerms(text).filter((t) => t.kind === "tag" && !t.inEdit && t.name === many.name);
      // The first stays where it is, the copies beside it.
      const one = removeTerms(result, find(result).slice(1));
      const at = find(one)[0];
      if (at) result = one.slice(0, at.start) + many.to.map((t) => pieceOf(many.name, t.weight ?? 1, at.grouped)).join(", ") + one.slice(at.end);
      continue;
    }
    const old = weighted(before), now = weighted(after);
    const named = promptTerms(result).filter((t) => t.kind === "tag" && !t.inEdit && t.name === (old?.name ?? before));
    // A tag there more than once: a weight change is of the one at `before`'s
    // weight, and of none when that doesn't tell them apart.
    const same = (old || now) && named.length > 1
      ? named.filter((t) => Math.round((t.weight ?? 1) * 1000) / 1000 === (old?.weight ?? 1)) : named;
    const term = named.length > 1 && (old || now) && same.length > 1 ? undefined : same[0];
    if (!term) continue;
    if (!old && !now) {
      result = replaceName(result, term, after);
      continue;
    }
    // In a group too: ComfyUI reads a tag's own weight in place of the group's.
    result = result.slice(0, term.start) + pieceOf(now?.name ?? after, now?.weight ?? 1, term.grouped) + result.slice(term.end);
  }
  if (removals.size) {
    result = removeTerms(result, promptTerms(result).filter((t) => t.kind !== "noise" && !t.inEdit && removals.has(t.name)));
  }
  for (const { before, after } of changes) {
    if (before || !after) continue;
    const now = weighted(after);
    result = now ? appendPiece(result, pieceOf(now.name, now.weight)) : appendTag(result, after);
  }
  return result;
}

/** The cast changes from `before` to `after` (the cast an edit proposes),
 * that taken one by one give its order: a character gone and one new in its
 * place, between the same others, pair up as a swap; the rest are removals
 * (`after` empty) and additions at the end (`before` empty). Unchanged
 * characters are left out, wherever they moved. Pure. */
export function castChanges(before: string[], after: string[]): Change[] {
  const stay = before.filter((c) => after.includes(c));
  /** The ones not in both, by how many that are come before them. */
  const runs = (cast: string[]) => {
    const out: string[][] = [[]];
    for (const c of cast) if (stay.includes(c)) out.push([]); else out[out.length - 1].push(c);
    return out;
  };
  const added = runs(after);
  const swaps = runs(before).flatMap((gone, i) => gone.map((c) => ({ before: c, after: added[i].shift() ?? "" })));
  return [...swaps, ...added.flat().map((c) => ({ before: "", after: c }))];
}
