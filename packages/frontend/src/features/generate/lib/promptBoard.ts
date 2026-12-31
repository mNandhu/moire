/**
 * The prompt board's model: which box each term of the Prompt (and of the
 * other layers) sits in, which tags repeat, what each box suggests. Pure;
 * `features/generate/components/PromptBoard.tsx` draws it.
 */
import { alsoIn } from "./prompt/promptCleanup";
import type { CharacterEntry } from "@/features/characters/lib/character";
import { promptTerms, type PromptTerm } from "@/features/generate/lib/prompt/promptOutline";
import { formatTag } from "@/features/tags/lib/tags";
import type { BoardSection, TagPlace } from "./queries";

/** A board box: a server section, or one the prompt's own syntax decides. */
export type BoxKey = BoardSection | "prose" | "resources";

// `expected` boxes read as Missing when empty, "person" ones only where the
// image has someone in it; `always` ones just show.
export const BOXES: { key: BoxKey; label: string; expected?: "any" | "person"; always?: boolean }[] = [
  { key: "subject", label: "Subject", expected: "person" },
  { key: "hair", label: "Hair", expected: "person" },
  { key: "eyes", label: "Eyes & gaze", expected: "person" },
  { key: "expression", label: "Expression", expected: "person" },
  { key: "body", label: "Body", always: true },
  { key: "attire", label: "Attire", expected: "person" },
  { key: "pose", label: "Pose & action", expected: "person" },
  { key: "framing", label: "Framing", expected: "person" },
  { key: "background", label: "Background", expected: "any" },
  { key: "lighting", label: "Lighting", expected: "any" },
  { key: "style", label: "Style" },
  { key: "other", label: "Other" },
  { key: "quality", label: "Quality" },
  { key: "resources", label: "LoRAs & embeddings" },
  { key: "prose", label: "Prose" },
];
// Boxes a tag can be typed into.
export const ADDABLE = new Set<BoxKey>(["subject", "hair", "eyes", "expression", "body", "attire", "pose", "framing", "background", "lighting", "style", "other"]);
// Boxes a Clear empties: the typed-into ones and the not-Danbooru ones.
const CLEARABLE = new Set<BoxKey>([...ADDABLE, "library", "unknown"]);

/** One of a layer's tags. `onToggle` strikes it out (or brings it back)
 * where the layer keeps it: a recipe's identity, an outfit pick. */
export type LayerTag = { tag: string; dropped?: boolean; onToggle?: () => void; self?: boolean; /** Of what they wear. */ worn?: boolean };

/** How a character's layer is keyed, before their tag. */
export const CHARACTER_KEY = "character:";

/** A layer other than the Prompt: a character (their recipe's tags, shown
 * in each box beside their avatar) or a text layer (prefix, preset). What
 * it covers keeps a part from reading as missing. */
export type BoardLayer = {
  key: string;
  label: string;
  character?: CharacterEntry;
  text?: string;
  /** The outfit a character wears, by name. */
  outfit?: string;
  tags?: LayerTag[];
  /** Strikes several of its tags at once (one state update, so none is lost); returns the undo. */
  onStrike?: (tags: string[]) => () => void;
};

export type Placed = PromptTerm & { box: BoxKey; place?: TagPlace; dropped?: boolean; self?: boolean; onToggle?: () => void };
export type Cover = { layer: BoardLayer; terms: Placed[] };

/** The tag a term stands for: an alias's own tag. */
export const tagOf = (t: Placed) => t.place?.alias_of ?? t.name;

/** A layer tag as a term (it has no place in the Prompt's text). */
export function layerTerm(t: LayerTag): PromptTerm & Pick<Placed, "dropped" | "self" | "onToggle"> {
  return { name: t.tag.toLowerCase(), written: formatTag(t.tag), kind: "tag", start: -1, end: -1, nameStart: -1, nameEnd: -1, grouped: false, dropped: t.dropped, self: t.self, onToggle: t.onToggle };
}

function boxOf(t: PromptTerm, place: TagPlace | undefined, boilerplate: (n: string) => boolean): BoxKey {
  if (t.kind === "lora" || t.kind === "embedding") return "resources";
  if (t.kind === "prose" || t.kind === "noise") return "prose";
  if (boilerplate(t.name) || boilerplate(place?.alias_of ?? "")) return "quality";
  return place?.section ?? "other";
}

/** Terms with where each belongs: its place (from `/tags/place`) and box. */
export function placeTerms(
  terms: readonly (PromptTerm & Partial<Placed>)[],
  places: Record<string, TagPlace> | undefined,
  boilerplate: (n: string) => boolean,
): Placed[] {
  return terms.map((t) => {
    const place = places?.[t.name];
    return { ...t, place, box: boxOf(t, place, boilerplate) };
  });
}

/** What a layer says, term by term. */
export const termsOf = (l: BoardLayer): (PromptTerm & Pick<Placed, "dropped" | "self" | "onToggle">)[] =>
  l.tags ? l.tags.map(layerTerm) : promptTerms(l.text ?? "");

/** The tags the layers send beside the Prompt (an alias as its tag), each with
 * the names of those that do. */
export function sentTags(layers: readonly BoardLayer[], places: Record<string, TagPlace> | undefined): Map<string, string[]> {
  const sent = new Map<string, string[]>();
  for (const l of layers) {
    for (const t of termsOf(l)) {
      if (t.kind !== "tag" || t.dropped || t.inEdit) continue;
      const tag = places?.[t.name]?.alias_of ?? t.name;
      const by = sent.get(tag) ?? [];
      if (!by.includes(l.label)) sent.set(tag, [...by, l.label]);
    }
  }
  return sent;
}

/** Whose tags a chip is one of, as named on it. */
export const PROMPT_LABEL = "Prompt";

/** Tags that go out more than once, each with who says it, as often as they
 * do (an alias counts as its tag; a struck-out one does not). */
export function repeatedTags(mine: readonly Placed[], layers: readonly Cover[]): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const say = (terms: readonly Placed[], who: string) => {
    for (const t of terms) if (!t.dropped) seen.set(tagOf(t), [...(seen.get(tagOf(t)) ?? []), who]);
  };
  say(mine, PROMPT_LABEL);
  for (const l of layers) say(l.terms, l.layer.label);
  return new Map([...seen].filter(([, who]) => who.length > 1));
}

/** Why a tag of `owner`'s is marked as a repeat: who else says it, or that
 * they say it twice themselves. Undefined when it isn't one. */
export function repeatText(repeats: ReadonlyMap<string, readonly string[]>, t: Placed, owner: string): string | undefined {
  const who = t.dropped ? undefined : repeats.get(tagOf(t));
  if (!who) return undefined;
  const others = [...new Set(who)].filter((w) => w !== owner);
  return others.length ? alsoIn(others) : "twice";
}

export function groupByBox(placed: readonly Placed[]): Map<BoxKey, Placed[]> {
  const out = new Map<BoxKey, Placed[]>();
  for (const t of placed) {
    const list = out.get(t.box);
    if (list) list.push(t);
    else out.set(t.box, [t]);
  }
  return out;
}

/** The layers' terms in a box. The character's own tag is filed here but
 * never drawn: a row of only that would be an avatar and a name with
 * nothing after them. */
export function coversOf(layers: readonly Cover[], box: BoxKey): Cover[] {
  return layers.flatMap((l) => {
    const terms = l.terms.filter((t) => t.box === box && !t.self);
    return terms.length ? [{ layer: l.layer, terms }] : [];
  });
}

/** Per layer, the tags in a box still on and strikable (what a Clear strikes). */
export function liveStrikes(layers: readonly Cover[], box: BoxKey): { layer: BoardLayer; tags: string[] }[] {
  return layers.map((l) => ({ layer: l.layer, tags: l.terms.filter((t) => t.box === box && !t.dropped && !t.self && t.onToggle).map((t) => t.name) }));
}

/** Whether a Clear on this box would take anything out. */
export function isClearable(box: BoxKey, byBox: ReadonlyMap<BoxKey, readonly Placed[]>, layers: readonly Cover[]): boolean {
  return CLEARABLE.has(box) && ((byBox.get(box)?.length ?? 0) > 0 || liveStrikes(layers, box).some((l) => l.tags.length > 0));
}

/** Boxes whose tags say someone is there. */
const OF_SOMEONE = new Set<BoxKey>(["subject", "hair", "eyes", "expression", "body", "attire"]);

/** Whether the image has someone in it: a character, or a tag about one. */
export function hasPerson(mine: readonly Placed[], layers: readonly Cover[]): boolean {
  if (layers.some((l) => l.layer.character)) return true;
  const live = [...mine, ...layers.flatMap((l) => l.terms)].filter((t) => !t.dropped);
  return !live.some((t) => tagOf(t) === "no_humans") && live.some((t) => OF_SOMEONE.has(t.box));
}

/** Each box's suggestions: the tags not yet in the Prompt, the library's
 * most used first, then Danbooru's most posted. */
export function rankOptions(
  offers: Partial<Record<BoardSection, [string, number][]>> | undefined,
  present: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
): Map<BoxKey, { _id: string; count: number }[]> {
  const out = new Map<BoxKey, { _id: string; count: number }[]>();
  for (const [k, list] of Object.entries(offers ?? {}) as [BoardSection, [string, number][]][]) {
    out.set(
      k,
      list
        .filter(([n]) => !present.has(n))
        .map(([n, posts]) => ({ _id: n, count: counts.get(n) ?? 0, posts }))
        .sort((a, b) => b.count - a.count || b.posts - a.posts)
        .map(({ _id, count }) => ({ _id, count })),
    );
  }
  return out;
}
