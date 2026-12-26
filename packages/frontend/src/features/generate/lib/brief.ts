/** The working brief of a Conversation branch: the feel the user is after,
 * what to keep, change and avoid, concerns still open, and their verdicts
 * on images. A branch is where the conversation builds from: the image the
 * user chose ("Continue from this"), with a brief of its own. Kept with the
 * thread; sent, bounded, with every request, so it outlasts a history cut
 * to fit. The user's own entries are authoritative: the model only adds,
 * and only what quotes the user (the server checks), and what it added
 * goes with the turn that added it (taken back, asked again). Pure. */

import type { GenerateForm } from "./generateForm";
import type { ComparisonPayload } from "./trials";
import { hashNumber, newId } from "./ids";

export const BRIEF_LISTS = ["keep", "change", "avoid", "concerns"] as const;
export type BriefList = typeof BRIEF_LISTS[number];
export const BRIEF_LABELS: Record<BriefList, string> = { keep: "Keep", change: "Change", avoid: "Avoid", concerns: "Open concerns" };
const VERDICTS = ["works", "off", "mixed"] as const;
export type VerdictKind = typeof VERDICTS[number];
export const VERDICT_LABELS: Record<VerdictKind, string> = { works: "Works", off: "Something's off", mixed: "Mixed" };
/** What a verdict can be about: optional, never asked for. */
export const FACETS = ["light", "framing", "texture", "colour", "proportions", "mood"] as const;

/** Who said it: the user (typed or picked here; `from`, the turn that added
 * an entry they then reworded), or the model reading the
 * user's message (`turn`, the turn whose answer added it; `said`, the
 * user's words it quotes). */
type Source = { source: "user"; from?: number } | { source: "chat"; turn: number; said?: string };
export type BriefItem = { id: number; text: string; why?: string } & Source;
/** `run`, the batch (id) that made the image. `private`, given on a private
 * turn: never sent. */
export type Verdict = { id: number; image: string; verdict: VerdictKind; facet?: string; note?: string; run?: number; private?: boolean } & Source;
export type Brief = {
  feel?: BriefItem;
  keep: BriefItem[]; change: BriefItem[]; avoid: BriefItem[]; concerns: BriefItem[];
  verdicts: Verdict[];
  /** What the user took out (normalized text): the model doesn't add it back. */
  removed?: string[];
  /** Entries a turn's message took back or reversed, with the turn: they
   * come back when that turn goes (taken back, asked again). */
  superseded?: Superseded[];
  /** Feels and verdicts replaced since, oldest first: the model's by a
   * later turn (the last one still standing comes back when that turn goes),
   * and those the user replaced where what stands now may be private: other
   * devices still have them (`threadShare`). */
  previousFeel?: BriefItem[];
  previousVerdicts?: Verdict[];
};
export type Superseded = { turn: number; list: BriefList; item: BriefItem };
export type Branch = {
  id: number;
  /** The image it builds from (id): none for the conversation's start. */
  baseline?: string;
  /** The branch it was built from. */
  parent?: number;
  created: number;
  brief: Brief;
  /** The draft as it was when the user left the branch: back on it, it returns. */
  draft?: GenerateForm;
  /** The brief before the user's last edit of it, for one Undo. */
  undo?: Brief;
};
/** The branch a thread starts on: id 0, no baseline. */
const MAIN_BRANCH = 0;

/** The most items a list holds, and verdicts sent (the server's limits). */
export const MAX_ITEMS = 12;
export const MAX_VERDICTS = 8;
/** The most a request's message takes (the server's limit). */
const MESSAGE_MAX = 1000;
/** The most branches a thread keeps: past it the oldest unused go. */
const MAX_BRANCHES = 12;

export const emptyBrief = (): Brief => ({ keep: [], change: [], avoid: [], concerns: [], verdicts: [] });

export function briefSize(b: Brief) {
  return (b.feel ? 1 : 0) + BRIEF_LISTS.reduce((n, k) => n + b[k].length, 0) + b.verdicts.length;
}

/** `text` as entries are told apart: lowercase words. */
const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim();

function nextId(b: Brief) {
  const ids = [b.feel?.id ?? 0, ...BRIEF_LISTS.flatMap(k => b[k].map(i => i.id)), ...b.verdicts.map(v => v.id)];
  return newId(ids);
}

const clip = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

/** A list `items` with `item` added, at most `MAX_ITEMS`: past it the
 * oldest the model added go first, the user's last. */
function capped<T extends { source: string }>(items: T[], max: number): T[] {
  const out = [...items];
  while (out.length > max) {
    const at = out.findIndex(i => i.source === "chat");
    out.splice(at >= 0 ? at : 0, 1);
  }
  return out;
}

/** The verdicts kept: every one on the newest batch judged and on the batch
 * judged last (its images are counted and marked by them), and at most
 * `MAX_VERDICTS` others. */
function cappedVerdicts(all: Verdict[]): Verdict[] {
  const newest = Math.max(-1, ...all.map(v => v.run ?? -1));
  const whole = (v: Verdict) => v.run != null && (v.run === newest || v.run === all[all.length - 1]?.run);
  const others = new Set(capped(all.filter(v => !whole(v)), MAX_VERDICTS));
  return all.filter(v => whole(v) || others.has(v));
}

const known = (b: Brief, text: string) => {
  const n = norm(text);
  return !n || (b.feel && norm(b.feel.text) === n) || BRIEF_LISTS.some(k => b[k].some(i => norm(i.text) === n));
};

// The user's edits. Each keeps the brief before it for Undo.

export function addItem(b: Brief, list: BriefList, text: string, why?: string): Brief {
  const t = clip(text, 200);
  if (!t || BRIEF_LISTS.some(k => b[k].some(i => norm(i.text) === norm(t)))) return b;
  const item: BriefItem = { id: nextId(b), text: t, ...(why?.trim() ? { why: clip(why, 200) } : {}), source: "user" };
  return { ...b, [list]: capped([...b[list], item], MAX_ITEMS), removed: b.removed?.filter(r => r !== norm(t)) };
}

/** Item `id` reworded by the user: theirs from then on. Empty removes it. */
export function editItem(b: Brief, list: BriefList, id: number, text: string): Brief {
  const t = clip(text, 200);
  if (!t) return removeItem(b, list, id);
  return { ...b, [list]: b[list].map((i): BriefItem => {
    if (i.id !== id) return i;
    const from = i.source === "chat" ? i.turn : i.from;
    return { id: i.id, text: t, ...(i.why ? { why: i.why } : {}), source: "user", ...(from != null ? { from } : {}) };
  }) };
}

export function removeItem(b: Brief, list: BriefList, id: number): Brief {
  const gone = b[list].find(i => i.id === id);
  if (!gone) return b;
  return { ...b, [list]: b[list].filter(i => i.id !== id), removed: [...new Set([...(b.removed ?? []), norm(gone.text)])].slice(-40) };
}

/** The user's own feel. Other words are a new one: its id says when. */
export function setFeel(b: Brief, text: string): Brief {
  const t = clip(text, 300);
  const from = b.feel?.source === "chat" ? b.feel.turn : b.feel?.from;
  if (!t) return { ...b, feel: undefined, previousFeel: undefined, removed: b.feel ? [...new Set([...(b.removed ?? []), norm(b.feel.text)])] : b.removed };
  return { ...b, feel: { id: b.feel?.text === t ? b.feel.id : nextId(b), text: t, source: "user", ...(from != null ? { from } : {}) } };
}

/** The user's verdict on `image`, made by batch `run`: it replaces any
 * earlier one on it. One given over a private one stays private (its words
 * may be the same), and over a turn's it says so, as `editItem`. */
export function setVerdict(b: Brief, image: string, verdict: VerdictKind, facet?: string, note?: string, run?: number, privateTurn?: boolean): Brief {
  const was = verdictOn(b, image);
  const secret = !!privateTurn || !!was?.private;
  const from = was?.source === "chat" ? was.turn : was?.from;
  const v: Verdict = {
    id: nextId(b), image, verdict, source: "user", ...(from != null ? { from } : {}),
    ...(secret ? { private: true } : {}),
    ...(facet ? { facet: clip(facet, 40) } : {}), ...(note?.trim() ? { note: clip(note, 300) } : {}),
    ...(run != null ? { run } : {}),
  };
  const before = was && (was.source === "chat" || (secret && !was.private)) ? [...(b.previousVerdicts ?? []), was].slice(-40) : b.previousVerdicts;
  return { ...b, previousVerdicts: before, verdicts: cappedVerdicts([...b.verdicts.filter(x => x.image !== image), v]) };
}

export function clearVerdict(b: Brief, image: string): Brief {
  return { ...b, previousVerdicts: b.previousVerdicts?.filter(v => v.image !== image), verdicts: b.verdicts.filter(v => v.image !== image) };
}

/** What the model is asked once the user has judged a batch: their verdicts
 * on its images, then what to say. `looked`: the image it is shown. Every
 * verdict is in it, within what a request takes: the whys are shortened,
 * then left out, then the images named by verdict. Pure. */
export function verdictMessage(rated: (Pick<Verdict, "verdict" | "facet" | "note"> & { number: number })[], of: number, looked: number) {
  const message = (verdicts: string) => `The user just judged ${of === 1 ? "the new image" : `${rated.length} of the ${of} new images`}: ${verdicts}. `
    + `Answer ${rated.length === 1 ? "that verdict" : "those verdicts together"} briefly: go by what they said over the check, `
    + `use what #${looked} shows, and suggest what to change next, if anything.`;
  for (const most of [300, 150, 80, 40, 0]) {
    const each = rated.map(v => {
      const note = v.note && most ? JSON.stringify(v.note.length > most ? v.note.slice(0, most - 1) + "…" : v.note) : "";
      const why = [v.facet, note].filter(Boolean).join(": ");
      return `#${v.number} ${v.verdict === "works" ? "works" : v.verdict === "off" ? "is off" : "is mixed"}${why && ` (${why})`}`;
    });
    const got = message(each.join("; "));
    if (got.length <= MESSAGE_MAX) return got;
  }
  const kinds = ([["works", "work"], ["off", "are off"], ["mixed", "are mixed"]] as const)
    .map(([kind, says]) => ({ says, numbers: rated.filter(v => v.verdict === kind).map(v => v.number) })).filter(k => k.numbers.length);
  const named = message(kinds.map(k => `${numberRanges(k.numbers)} ${k.says}`).join("; "));
  return named.length <= MESSAGE_MAX ? named : message(kinds.map(k => `${k.numbers.length} ${k.says}`).join("; "));
}

/** Image numbers in short: "#1 to #4, #7". */
function numberRanges(numbers: number[]): string {
  const runs: [number, number][] = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => a === b ? `#${a}` : `#${a} to #${b}`).join(", ");
}

export const verdictOn = (b: Brief, image: string) => b.verdicts.find(v => v.image === image);

// What the model adds.

type Note = { text: string; said?: string; why?: string };
/** The server's grounded additions (`brief` on an answer). */
export type BriefUpdate = {
  feel?: Note;
  keep?: Note[]; change?: Note[]; avoid?: Note[]; concerns?: Note[];
  verdict?: { verdict: VerdictKind; image?: string; facet?: string; said?: string; why?: string };
  /** Entries of the brief the message took back (their text as sent). */
  drop?: string[];
};

/** Which way a list points: keep and change want a thing, avoid doesn't. */
const LEAN: Partial<Record<BriefList, 1 | -1>> = { keep: 1, change: 1, avoid: -1 };
const wordsOf = (text: string) => new Set(norm(text).split(" ").filter(w => w.length > 2));
/** Whether one entry's words hold all of the other's: "neon signs" in
 * "a few dim neon signs". */
function overlaps(a: string, b: string) {
  const x = wordsOf(a), y = wordsOf(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every(w => big.has(w));
}

/** `b` without the entries the latest message took back or now points
 * the other way on: the user's latest words win over their earlier ones. */
function superseded(b: Brief, update: BriefUpdate, turn: number): Brief {
  const dropped = new Set((update.drop ?? []).map(norm));
  const incoming = BRIEF_LISTS.flatMap(list => (update[list] ?? []).filter(n => typeof n?.text === "string").map(n => ({ list, text: n.text })));
  const goes = (list: BriefList, i: BriefItem) => dropped.has(norm(i.text))
    || incoming.some(n => LEAN[n.list] && LEAN[list] && LEAN[n.list] !== LEAN[list] && overlaps(n.text, i.text));
  if (!dropped.size && !incoming.length) return b;
  const gone: Superseded[] = BRIEF_LISTS.flatMap(list => b[list].filter(i => goes(list, i)).map(item => ({ turn, list, item })));
  if (!gone.length) return b;
  const lists = BRIEF_LISTS.map(k => b[k].filter(i => !goes(k, i)));
  return {
    ...b, ...Object.fromEntries(BRIEF_LISTS.map((k, i) => [k, lists[i]])),
    superseded: [...(b.superseded ?? []), ...gone].slice(-40),
  };
}

/** `b` with what turn `turn`'s answer added: only what isn't there or
 * taken out by the user, never over the user's own feel or verdict.
 * `image` resolves a verdict's image (its "#N", else the image the turn
 * was about); none, the verdict is left out. `run`, the batch that made
 * that image. */
export function foldUpdate(b: Brief, update: BriefUpdate | undefined, turn: number, image: (label?: string) => string | undefined,
  run?: (image: string) => number | undefined): Brief {
  if (!update) return b;
  let out = superseded(b, update, turn);
  const removed = new Set(b.removed ?? []);
  const fresh = (text: string) => !known(out, text) && !removed.has(norm(text));
  const from = (n: { said?: string }) => ({ source: "chat" as const, turn, ...(n.said ? { said: clip(n.said, 300) } : {}) });
  for (const list of BRIEF_LISTS) {
    for (const n of update[list] ?? []) {
      if (typeof n?.text !== "string" || !fresh(n.text)) continue;
      const item: BriefItem = { id: nextId(out), text: clip(n.text, 200), ...(n.why ? { why: clip(n.why, 200) } : {}), ...from(n) };
      out = { ...out, [list]: capped([...out[list], item], MAX_ITEMS) };
    }
  }
  const feel = update.feel;
  if (feel?.text && out.feel?.source !== "user" && !removed.has(norm(feel.text))) {
    out = {
      ...out,
      previousFeel: out.feel ? [...(out.previousFeel ?? []), out.feel].slice(-40) : out.previousFeel,
      feel: { id: out.feel?.id ?? nextId(out), text: clip(feel.text, 300), ...from(feel) },
    };
  }
  const v = update.verdict;
  const target = v && VERDICTS.includes(v.verdict) ? image(v.image) : undefined;
  const previous = target ? verdictOn(out, target) : undefined;
  if (v && target && previous?.source !== "user") {
    const verdict: Verdict = {
      id: nextId(out), image: target, verdict: v.verdict, ...from(v),
      ...(v.facet ? { facet: clip(v.facet, 40) } : {}), ...(v.why ? { note: clip(v.why, 300) } : {}),
      ...(run?.(target) != null ? { run: run(target) } : {}),
    };
    out = {
      ...out,
      previousVerdicts: previous ? [...(out.previousVerdicts ?? []), previous].slice(-40) : out.previousVerdicts,
      verdicts: cappedVerdicts([...out.verdicts.filter(x => x.image !== target), verdict]),
    };
  }
  return out;
}

/** `b` without what the model added on turns no longer there (`live`, the
 * ids still there): taken back, asked again, dropped. The same brief
 * (object) when nothing goes. */
function withoutTurns(b: Brief, live: Set<number>): Brief {
  const kept = <T extends Source>(x: T) => x.source === "user" || live.has(x.turn);
  // What a turn no longer there took back comes back first.
  const back = (b.superseded ?? []).filter(s => !live.has(s.turn));
  if (back.length) {
    const restored = { ...b, superseded: (b.superseded ?? []).filter(s => live.has(s.turn)) };
    for (const { list, item } of back) {
      if (!restored[list].some(i => norm(i.text) === norm(item.text))) restored[list] = capped([...restored[list], item], MAX_ITEMS);
    }
    return withoutTurns(restored, live);
  }
  const lists = BRIEF_LISTS.map(k => b[k].filter(kept));
  const previousFeel = b.previousFeel?.filter(kept);
  const previousVerdicts = b.previousVerdicts?.filter(kept);
  const restored = new Set<Verdict>();
  const verdicts = b.verdicts.flatMap(v => {
    if (kept(v)) return [v];
    const prior = [...(previousVerdicts ?? [])].reverse().find(p => p.image === v.image);
    if (!prior) return [];
    restored.add(prior);
    return [prior];
  });
  const feel = b.feel && !kept(b.feel) ? previousFeel?.pop() : b.feel;
  if (feel === b.feel && !restored.size && verdicts.length === b.verdicts.length
    && previousFeel?.length === b.previousFeel?.length && previousVerdicts?.length === b.previousVerdicts?.length
    && lists.every((l, i) => l.length === b[BRIEF_LISTS[i]].length)) return b;
  return { ...b, feel, verdicts, previousFeel, previousVerdicts: previousVerdicts?.filter(v => !restored.has(v)), ...Object.fromEntries(BRIEF_LISTS.map((k, i) => [k, lists[i]])) };
}

// Branches.

type Branched = { branches?: Branch[]; branch?: number; turns: { id?: number }[]; last?: number };

/** The thread's branches: its start (`MAIN_BRANCH`) when it has none saved. */
export function branchesOf(t: Branched): Branch[] {
  return t.branches?.length ? t.branches : [{ id: MAIN_BRANCH, created: t.last ?? 0, brief: emptyBrief() }];
}
export function activeBranch(t: Branched): Branch {
  const all = branchesOf(t);
  return all.find(b => b.id === t.branch) ?? all[0];
}

/** `t`'s branches with branch `id` changed by `fn` (the start made real
 * when there were none). */
export function withBranch(t: Branched, id: number, fn: (b: Branch) => Branch): { branches: Branch[] } {
  return { branches: branchesOf(t).map(b => b.id === id ? fn(b) : b) };
}

/** The user's edit of the active branch's brief, undoable once. */
export function editBrief(t: Branched, fn: (b: Brief) => Brief): { branches: Branch[] } {
  const at = activeBranch(t);
  return withBranch(t, at.id, b => {
    const next = fn(b.brief);
    return next === b.brief ? b : { ...b, brief: next, undo: b.brief };
  });
}
export function undoBrief(t: Branched): { branches: Branch[] } {
  const at = activeBranch(t);
  return withBranch(t, at.id, b => b.undo ? { ...b, brief: b.undo, undo: undefined } : b);
}

/** `b` with an entry said twice (added on two devices at once) kept once:
 * the user's own, else the first. The same brief when there is none. Pure. */
export function distinct(b: Brief): Brief {
  let out = b;
  for (const list of BRIEF_LISTS) {
    const best = new Map<string, BriefItem>();
    for (const i of b[list]) {
      const had = best.get(norm(i.text));
      if (!had || (had.source === "chat" && i.source === "user") || (had.source === i.source && i.id < had.id)) best.set(norm(i.text), i);
    }
    if (best.size < b[list].length) out = { ...out, [list]: b[list].filter(i => best.get(norm(i.text)) === i) };
  }
  return out;
}

/** A new branch building from `baseline`, its brief the active one's (what
 * the user said so far still holds), made the active one; `draft`, the
 * draft as it is now, kept on the branch left. The branch already built
 * from `baseline` is switched to instead. */
export function buildFrom(t: Branched, baseline: string, draft: GenerateForm, now = Date.now()): { branches: Branch[]; branch: number; created: boolean } {
  const all = branchesOf(t);
  const at = activeBranch(t);
  const existing = all.find(b => b.baseline === baseline);
  const left = all.map(b => b.id === at.id ? { ...b, draft } : b);
  if (existing) return { branches: left, branch: existing.id, created: false };
  const branch: Branch = { id: hashNumber(baseline), baseline, parent: at.id, created: now, brief: at.brief };
  // Past the most kept, the oldest one not in use (never the start).
  let branches = [...left, branch];
  while (branches.length > MAX_BRANCHES) {
    const old = branches.findIndex(b => b.id !== MAIN_BRANCH && b.id !== branch.id);
    branches = branches.filter((_, i) => i !== old);
  }
  return { branches, branch: branch.id, created: true };
}

/** Switch to branch `id`, the draft as it is now kept on the one left. */
export function switchBranch(t: Branched, id: number, draft: GenerateForm): { branches: Branch[]; branch: number } {
  const at = activeBranch(t);
  return { branches: branchesOf(t).map(b => b.id === at.id && b.id !== id ? { ...b, draft } : b), branch: id };
}

/** `t`'s briefs without what turns no longer there added: `t` itself
 * when nothing goes. */
export function prunedBriefs<T extends Branched>(t: T): T {
  if (!t.branches?.length) return t;
  const live = new Set(t.turns.map(x => x.id).filter((x): x is number => x != null));
  let changed = false;
  const branches = t.branches.map(b => {
    const brief = withoutTurns(b.brief, live);
    const undo = b.undo && withoutTurns(b.undo, live);
    if (brief === b.brief && undo === b.undo) return b;
    changed = true;
    return { ...b, brief, undo };
  });
  return changed ? { ...t, branches } : t;
}

// Reading back what was saved: whatever is malformed is dropped, never the thread.

const str = (x: unknown, max: number) => typeof x === "string" && x.trim() ? x.slice(0, max) : undefined;
function source(x: Record<string, unknown>): Source | null {
  if (x.source === "user") return { source: "user", ...(typeof x.from === "number" ? { from: x.from } : {}) };
  if (x.source === "chat" && typeof x.turn === "number") return { source: "chat", turn: x.turn, ...(str(x.said, 300) ? { said: str(x.said, 300) } : {}) };
  return null;
}
function readItem(x: unknown): BriefItem | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  const text = str(r.text, 300);
  const s = source(r);
  if (!text || !s || typeof r.id !== "number") return null;
  return { id: r.id, text, ...(str(r.why, 200) ? { why: str(r.why, 200) } : {}), ...s };
}
function readVerdict(x: unknown): Verdict | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  const s = source(r);
  const image = str(r.image, 2000);
  if (!s || !image || typeof r.id !== "number" || !VERDICTS.includes(r.verdict as VerdictKind)) return null;
  return {
    id: r.id, image, verdict: r.verdict as VerdictKind, ...s,
    ...(str(r.facet, 40) ? { facet: str(r.facet, 40) } : {}), ...(str(r.note, 300) ? { note: str(r.note, 300) } : {}),
    ...(typeof r.run === "number" ? { run: r.run } : {}),
    ...(r.private === true ? { private: true } : {}),
  };
}
function readBrief(x: unknown): Brief {
  if (!x || typeof x !== "object") return emptyBrief();
  const r = x as Record<string, unknown>;
  const list = (v: unknown) => Array.isArray(v) ? v.map(readItem).filter((i): i is BriefItem => !!i).slice(-MAX_ITEMS) : [];
  const feel = readItem(r.feel);
  return {
    ...(feel ? { feel } : {}),
    keep: list(r.keep), change: list(r.change), avoid: list(r.avoid), concerns: list(r.concerns),
    verdicts: Array.isArray(r.verdicts) ? cappedVerdicts(r.verdicts.map(readVerdict).filter((v): v is Verdict => !!v)) : [],
    ...(Array.isArray(r.removed) ? { removed: r.removed.filter((s): s is string => typeof s === "string").slice(-40) } : {}),
    ...(Array.isArray(r.previousFeel) ? { previousFeel: r.previousFeel.map(readItem).filter((i): i is BriefItem => !!i).slice(-40) } : {}),
    ...(Array.isArray(r.previousVerdicts) ? { previousVerdicts: r.previousVerdicts.map(readVerdict).filter((v): v is Verdict => !!v).slice(-40) } : {}),
    ...(Array.isArray(r.superseded) ? { superseded: r.superseded.map(readSuperseded).filter((s): s is Superseded => !!s).slice(-40) } : {}),
  };
}
function readSuperseded(x: unknown): Superseded | null {
  if (!x || typeof x !== "object") return null;
  const r = x as Record<string, unknown>;
  const item = readItem(r.item);
  return item && typeof r.turn === "number" && BRIEF_LISTS.includes(r.list as BriefList) ? { turn: r.turn, list: r.list as BriefList, item } : null;
}
/** A thread's saved branches, as far as they read; undefined for none.
 * `restore` reads a draft back. */
export function readBranches(x: unknown, restore: (f: GenerateForm) => GenerateForm): Branch[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out: Branch[] = [];
  for (const b of x) {
    if (!b || typeof b !== "object" || typeof b.id !== "number" || out.some(o => o.id === b.id)) continue;
    let draft: GenerateForm | undefined;
    try { draft = b.draft && typeof b.draft === "object" ? restore(b.draft) : undefined; } catch { draft = undefined; }
    out.push({
      id: b.id, created: typeof b.created === "number" ? b.created : 0, brief: readBrief(b.brief),
      ...(str(b.baseline, 2000) ? { baseline: b.baseline } : {}),
      ...(typeof b.parent === "number" ? { parent: b.parent } : {}),
      ...(draft ? { draft } : {}),
      ...(b.undo ? { undo: readBrief(b.undo) } : {}),
    });
  }
  return out.length ? out : undefined;
}

// As a request carries it.

/** An entry as sent: with the user's words it came from, so what they said
 * (a reason the model didn't split off) outlasts a history cut to fit. */
type PayloadItem = { text: string; why?: string; said?: string };
const saidOf = (x: Source) => x.source === "chat" && x.said ? { said: x.said.slice(0, 300) } : {};

export type BriefPayload = {
  feel?: string;
  keep: PayloadItem[]; change: PayloadItem[]; avoid: PayloadItem[]; concerns: PayloadItem[];
  verdicts: { image: string; image_id: string; verdict: VerdictKind; facet?: string; note?: string; said?: string }[];
  baseline?: string;
  /** The prompt the baseline actually ran with, for going back to it. */
  baseline_prompt?: string;
  baseline_negative?: string;
  baseline_characters?: string[];
  /** The branch's comparisons (`lib/trials`), images by label. */
  comparisons?: ComparisonPayload[];
  /** Each label's image id: for the server's own recheck, never shown to
   * the model. */
  images?: Record<string, string>;
};

/** What a request adds to the brief beside it: the branch's comparisons
 * (`trials.comparisonsPayload`) and the baseline's own prompt. */
export type BriefExtras = {
  comparisons?: ComparisonPayload[]; images?: Record<string, string>; baselinePrompt?: string;
  baselineRest?: { negative: string; characters: string[] };
  /** Whether an image was made with anything a private turn wrote: no
   * verdict on it is sent. */
  isPrivate?: (image: string) => boolean;
};

/** The brief as a request sends it, within the server's limits, images
 * by their number in the conversation (`label`, "#4"), with verdict ids
 * for the server's visibility recheck;
 * `extras`, the branch's comparisons and the baseline's prompt, sent even
 * when the brief is empty (they outlast a history cut the same way).
 * Undefined when there is nothing to send. */
export function briefPayload(b: Brief, baseline: string | undefined, label: (image: string) => string | undefined, extras: BriefExtras = {}): BriefPayload | undefined {
  const compared = extras.comparisons?.length ? extras.comparisons : undefined;
  const verdicts = b.verdicts.filter(v => !v.private && !extras.isPrivate?.(v.image));
  if (briefSize({ ...b, verdicts }) === 0 && !baseline && !compared) return undefined;
  const items = (l: BriefItem[]) => l.slice(-MAX_ITEMS).map(i => ({
    text: i.text.slice(0, 200), ...(i.why ? { why: i.why.slice(0, 200) } : saidOf(i)),
  }));
  const base = baseline ? label(baseline) : undefined;
  // The baseline's prompt goes whole, with its id for the server's recheck
  // (a hidden baseline's prompt never leaves).
  const prompt = base && baseline && extras.baselinePrompt?.trim() ? extras.baselinePrompt : undefined;
  const images = { ...(compared ? extras.images : {}), ...(prompt ? { [base!]: baseline! } : {}) };
  return {
    ...(b.feel ? { feel: b.feel.text.slice(0, 300) } : {}),
    keep: items(b.keep), change: items(b.change), avoid: items(b.avoid), concerns: items(b.concerns),
    verdicts: verdicts.slice(-MAX_VERDICTS).map(v => ({
      image: label(v.image) ?? "an earlier image", image_id: v.image, verdict: v.verdict,
      ...(v.facet ? { facet: v.facet } : {}), ...(v.note ? { note: v.note } : saidOf(v)),
    })),
    ...(base ? { baseline: base } : {}),
    ...(prompt ? { baseline_prompt: prompt } : {}),
    ...(prompt && extras.baselineRest ? { baseline_negative: extras.baselineRest.negative, baseline_characters: extras.baselineRest.characters } : {}),
    ...(compared ? { comparisons: compared } : {}),
    ...(Object.keys(images).length ? { images } : {}),
  };
}
