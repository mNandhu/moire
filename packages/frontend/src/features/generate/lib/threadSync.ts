/** Keeping a conversation in step with the server's copy, which other
 * devices write too (docs/dev/llm-integration-plan.md, "Conversations on
 * every device"). What is compared is always what the thread shares
 * (`threadShare`), against its hash when last in step: private content is
 * never sent, nor mistaken for a change. The server refuses a write made
 * on an older revision, so every merge happens here. Pure. */

import { NEW_THREAD_NAME, type Desk, type Thread, type Turn } from "./conversationState";
import { recipeEdits } from "./recipeEdits";
import { restore } from "./generateDraft";
import { canonical, hashOf, omit } from "./ids";
import { branchOf, deskOf, fromParts, kindOf, partId, plain, readDesk, toParts, type Parts } from "./threadParts";
import { share, type Foreign, type Shared } from "./threadShare";
import { mayBeHeld, type Comparison } from "./trials";

export type Sync = {
  /** The server's revision this device has; 0, not there yet. */
  rev: number;
  /** Each part there: the hash of what this device shares of it, as it was
   * when last in step (the server's own may differ: a desk not taken). */
  base: Record<string, string>;
  /** The parts another device wrote (`threadShare.Foreign`). */
  foreign: Foreign;
  /** The desk when last in step: what the page fills in by itself since is
   * no change (`deskChanged`). */
  desk?: Desk;
};
export const NOT_SYNCED: Sync = { rev: 0, base: {}, foreign: {} };

/** A part as the server answers it; `data` null, deleted. */
export type Change = { id: string; data: unknown; by?: string };

const PLACE = (order: unknown) => hashOf({ private: true, order });
const isPlace = (x: unknown): x is { order: number } => !!x && typeof x === "object" && (x as Turn).private === true;

/** Whether the user (or an answer) changed the desk from `was`, rather
 * than the page filling in a default. */
function deskChanged(was: Desk | undefined, now: Desk): boolean {
  if (!was) return true;
  const a = restore(was.draft), b = restore(now.draft);
  const rest = (d: Desk, f: typeof a) => canonical([d.locks, d.active, d.branch ?? null, d.seen && [d.seen.prompt, d.seen.negative, d.seen.characters], f.prompt, f.negative, f.count, f.perRequest, f.remix]);
  return rest(was, a) !== rest(now, b) || recipeEdits(a, b).length > 0;
}

/** Whether there is anything to save of a conversation the server doesn't
 * have: an untouched new one would show up in every browser's list. */
export const worthSaving = (t: Thread) =>
  t.name !== NEW_THREAD_NAME || !!t.turns.length || !!t.branches?.length || !!t.compares?.length || !!t.comparisons?.length || !!t.runs?.length;

export type Outgoing = { parts: Parts; hashes: Record<string, string> };

/** What the server has yet to hear of `t`: parts changed, and null for
 * those gone. A part now held back stays there as it was last shared,
 * unless a turn saved there has turned private since: then what followed
 * from it goes too. */
export function outgoing(t: Thread, sync: Sync, shared: Shared = share(t, sync.foreign)): Outgoing {
  const parts: Parts = {}, hashes: Record<string, string> = {};
  const retracted = Object.entries(shared.parts).some(([id, x]) =>
    kindOf(id) === "turn" && isPlace(x) && sync.base[id] != null && sync.base[id] !== PLACE(x.order));
  for (const [id, x] of Object.entries(shared.parts)) {
    const hash = hashOf(x);
    if (sync.base[id] === hash) continue;
    if (id === "desk" && sync.base.desk && !deskChanged(sync.desk, x as Desk)) continue;
    parts[id] = x;
    hashes[id] = hash;
  }
  for (const id of Object.keys(sync.base)) {
    if (id in shared.parts) continue;
    if (shared.withheld.has(id) && !retracted && kindOf(id) !== "compare") continue;
    parts[id] = null;
  }
  return { parts, hashes };
}

const only = (foreign: Foreign, parts: object): Foreign => Object.fromEntries(Object.entries(foreign).filter(([id]) => id in parts));

/** `sync` once the server took `out` as revision `rev`. */
export function sent(sync: Sync, out: Outgoing, rev: number): Sync {
  const base = { ...sync.base };
  for (const [id, x] of Object.entries(out.parts)) if (x === null) delete base[id]; else base[id] = out.hashes[id];
  return {
    ...sync, rev, base, foreign: only(sync.foreign, base),
    ...(out.parts.desk ? { desk: out.parts.desk as Desk } : {}),
  };
}

/** How far a turn's proposal has come: applied, else settled or answered,
 * else still open, else nothing yet. */
const settledness = (t: Turn) => t.changes?.length && t.recipe && !t.dismissed ? 3 : t.changes || t.reply ? 2 : t.open ? 1 : 0;

/** One turn changed on both sides. A private one here stands over any copy
 * from before it was private. */
function mergeTurn(mine: Turn, theirs: Turn): Turn {
  if (isPlace(mine)) return mine;
  if (mine.batch && theirs.batch) {
    return {
      ...theirs, ...mine, reviewed: mine.reviewed || theirs.reviewed, picked: mine.picked ?? theirs.picked,
      batch: { ...theirs.batch, ...mine.batch, outputs: mine.batch.outputs ?? theirs.batch.outputs, trial: mine.batch.trial ?? theirs.batch.trial },
    };
  }
  return settledness(theirs) > settledness(mine) ? { ...theirs, order: mine.order } : mine;
}

function mergeComparison(mine: Comparison, theirs: Comparison): Comparison {
  // A clear names each judgment the server may hold, the one not kept here too.
  const ids = (last: Comparison, other: Comparison) => {
    const all = new Set([mine, theirs].flatMap(c => c.heldIds ?? []));
    if (other.id !== last.id && mayBeHeld(other)) all.add(other.id);
    all.delete(last.id);
    return all.size ? { held: true, heldIds: [...all] } : {};
  };
  if (mine.id !== theirs.id) {
    const [last, other] = theirs.at > mine.at ? [theirs, mine] : [mine, theirs];
    return { ...last, ...ids(last, other) };
  }
  return { ...theirs, ...mine, evidence: mine.evidence ?? theirs.evidence, stored: mine.stored ?? theirs.stored, held: mine.held || theirs.held, ...ids(mine, theirs) };
}

/** Whether two desks are the same recipe, locks and branch. */
export const sameDesk = (a: Desk, b: Desk) => canonical([a.locks, a.branch ?? null]) === canonical([b.locks, b.branch ?? null])
  && a.draft.prompt === b.draft.prompt && !recipeEdits(a.draft, b.draft).length && !recipeEdits(b.draft, a.draft).length;

/** `t` with what the server heard since (`changes`, up to `rev`), and
 * where that leaves the two. `me`, this page: its own write whose answer
 * got lost comes back as one; `ours`, whether a writer is this browser
 * (another of its tabs), whose private turns are this device's too.
 * `shown`: the desk is under the user's hands, so another device's is only
 * offered (`elsewhere`). */
export function reconcile(t: Thread, sync: Sync, changes: Change[], rev: number, me: string, shown: boolean, ours: (by: string) => boolean = by => by === me): { thread: Thread; sync: Sync } {
  const foreign: Record<string, string> = { ...sync.foreign };
  const mine = share(t, foreign);
  const waiting = outgoing(t, sync, mine).parts;
  /** Only just listed here: what it stands in with is nobody's change. */
  const blank = !sync.rev && !worthSaving(t);
  const parts = toParts(t);
  const base = { ...sync.base };
  const adopted = new Set<string>();
  /** Those of them written on another device. */
  const theirs = new Set<string>();
  let elsewhere = t.elsewhere;
  let desk = sync.desk;
  const displaced: string[] = [];
  const drop = (id: string) => { delete parts[id]; };

  for (const { id, data, by } of changes) {
    const kind = kindOf(id);
    const got = data == null ? null : plain(data);
    if (by === me) {
      if (got) base[id] = hashOf(got); else delete base[id];
      if (id === "desk" && got) desk = got as Desk;
      continue;
    }
    const has = mine.parts[id];
    if (got && has !== undefined && hashOf(has) === hashOf(got)) {
      base[id] = hashOf(got);
      if (id === "desk") { desk = got as Desk; elsewhere = undefined; }
      continue;
    }
    // Another tab's private turn, not read from the browser's store yet.
    if (kind === "turn" && isPlace(got) && has === undefined && ours(by ?? "")) continue;
    const changed = !blank && id in waiting;
    if (id === "desk") {
      const read = readDesk(got);
      if (!read) continue;
      if (shown) elsewhere = sameDesk(read, deskOf(t)) ? undefined : read;
      else if (!changed && !mine.withheld.has(id)) { parts.desk = got; adopted.add(id); elsewhere = undefined; }
      continue;
    }
    if (got === null) {
      delete base[id];
      // Changed here since, it stands and is sent again. What only this
      // device has was never there to delete.
      if ((changed && has !== undefined) || mine.withheld.has(id)) continue;
      // Nor does a private turn go because its place was taken away.
      if (kind === "turn" && isPlace(has) && !(parts[id] as Turn).elsewhere) continue;
      drop(id);
      if (kind === "item") drop(id.replace("item", "gone"));
      delete foreign[id];
      continue;
    }
    if (kind === "top") {
      parts.top = { n: Math.max(Number((parts.top as { n: number } | undefined)?.n) || 0, Number((got as { n: number }).n) || 0) };
      adopted.add(id);
      base[id] = hashOf(got);
      continue;
    }
    if (kind === "number") {
      const image = (got as { image: string }).image;
      const had = (parts[id] as { image: string } | undefined)?.image;
      if (had && had !== image) displaced.push(had);
      for (const [other, x] of Object.entries(parts)) {
        if (other !== id && kindOf(other) === "number" && (x as { image: string }).image === image) drop(other);
      }
      parts[id] = got;
      adopted.add(id);
      if (!ours(by ?? "")) theirs.add(id); else delete foreign[id];
      continue;
    }
    // Held back here, under the same id: this device's own stands, but a
    // name the user has since given elsewhere is no secret.
    if (mine.withheld.has(id) && kind !== "name") { base[id] = hashOf(got); continue; }
    if (changed && has !== undefined && !isPlace(got)) {
      const own = parts[id];
      parts[id] = kind === "turn" ? plain(mergeTurn(own as Turn, got as Turn))
        : kind === "compare" ? plain(mergeComparison(own as Comparison, got as Comparison)) : own;
      base[id] = hashOf(got);
      continue;
    }
    // This device's own private turn stands whatever comes under its id.
    if (kind === "turn" && isPlace(has) && !(parts[id] as Turn).elsewhere) { base[id] = hashOf(got); continue; }
    parts[id] = got;
    adopted.add(id);
    if (!ours(by ?? "")) theirs.add(id); else delete foreign[id];
    if (kind === "item") drop(id.replace("item", "gone"));
  }

  // Undo would put a whole brief back, and what came since would go.
  for (const id of changes.map(c => c.id)) {
    if (["feel", "item", "verdict", "gone", "removed"].includes(kindOf(id))) drop(partId.undo(branchOf(id)));
  }
  let thread = fromParts(parts, { ...t, elsewhere });
  if (displaced.length) thread = renumbered(thread, t.numbers ?? {}, displaced);

  const all = toParts(thread);
  for (const id of theirs) if (all[id] !== undefined) foreign[id] = hashOf(all[id]);
  // In step again with what was taken, as this device shares it.
  const now = share(thread, foreign);
  for (const id of adopted) {
    if (now.parts[id] === undefined) { delete base[id]; continue; }
    base[id] = hashOf(now.parts[id]);
    if (id === "desk") desk = now.parts[id] as Desk;
  }
  // No desk came with it: the one it stands on is nobody's, so it isn't
  // sent until someone changes it.
  if (blank && base.desk === undefined && now.parts.desk) {
    base.desk = hashOf(now.parts.desk);
    desk = now.parts.desk as Desk;
  }
  return { thread, sync: { rev, base, foreign: only(foreign, all), desk } };
}

/** `t` with the desk another device left it (`Thread.elsewhere`) put in
 * place, and in step with it. Pure. */
export function takeDesk(t: Thread, sync: Sync): { thread: Thread; sync: Sync } {
  if (!t.elsewhere) return { thread: t, sync };
  const branch = t.branches?.some(b => b.id === t.elsewhere!.branch) ? t.elsewhere.branch : undefined;
  const thread: Thread = { ...t, ...omit(t.elsewhere, "asked"), branch, elsewhere: undefined,
    privateRecipe: t.elsewhere.privateRecipe || t.privateRecipe };
  const desk = share(thread, sync.foreign).parts.desk;
  return { thread, sync: desk ? { ...sync, base: { ...sync.base, desk: hashOf(desk) }, desk: desk as Desk } : sync };
}

/** `t` with outputs `images`, whose numbers another device gave at the same
 * time, numbered next, and the app's own notes naming them put right. */
function renumbered(t: Thread, was: Record<string, number>, images: string[]): Thread {
  const numbers = { ...t.numbers };
  let next = Math.max(t.top ?? 0, ...Object.values(numbers)) + 1;
  let turns = t.turns;
  for (const image of images) {
    if (numbers[image] != null) continue;
    const before = was[image], after = next++;
    numbers[image] = after;
    turns = turns.map(x => x.took === image && !x.changes
      ? { ...x, reply: x.reply.replace(new RegExp(`#${before}(?!\\d)`, "g"), `#${after}`) } : x);
  }
  return { ...t, numbers, turns, top: next - 1 };
}
