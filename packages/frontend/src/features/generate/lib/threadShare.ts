/** What of a conversation may leave this device: the one place that decides
 * it, for everything sent to `/llm/conversations`
 * (docs/dev/llm-integration-plan.md, "Conversations on every device").
 * A private turn goes as its place alone, and nothing it wrote or caused
 * goes at all; where that can't be told, it stays. Pure. */

import type { Proposal } from "../components/conversationLocks";
import { quiet, type Desk, type Pending, type Thread, type Turn } from "../components/conversationState";
import type { BriefItem, Superseded, Verdict } from "./brief";
import { hashOf, omit } from "./ids";
import { turnPictures } from "./pictures";
import { branchOf, kindOf, partId, plain, toParts, type Parts } from "./threadParts";
import { sharing, type Comparison } from "./trials";

export type Shared = {
  parts: Parts;
  /** Parts there are that stay here. */
  withheld: Set<string>;
  /** The images of the user's own that may go: those a turn that goes names. */
  pictures: Set<string>;
};

const place = (t: Turn) => ({ private: true, order: t.order });
const proposal = (p: Pending) => ({
  options: p.options.map((o): Proposal => ({ ...o, calls: quiet(o.calls ?? []) })), base: p.base,
});

/** The parts another device wrote (ids), each with the hash of what it
 * wrote: rewritten here since, a part is this device's own. */
export type Foreign = Readonly<Record<string, string>>;

/** The rule of `trials.sharing` on a thread, told what came from elsewhere.
 * A turn marked private with its words here is this device's, whatever
 * `foreign` says. */
export const sharingOf = (t: Thread, foreign: Foreign) =>
  sharing(t.turns, turn => !!turn.elsewhere || (turn.id != null && partId.turn(turn.id) in foreign
    && !turn.private && !turn.kept && !turn.batch?.private && !turn.batch?.trial?.private));

/** `t` as other devices may have it. What `foreign`
 * holds as it was written can't carry a private turn of this device. */
export function share(t: Thread, foreign: Foreign): Shared {
  const rule = sharingOf(t, foreign);
  const turns = new Map(t.turns.map(x => [x.id, x]));
  /** Whether what turn `id` added stays: one no longer there can't say. */
  const from = (id: number | undefined) => {
    if (id == null) return false;
    const turn = turns.get(id);
    return turn ? rule.turn(turn) : rule.any;
  };
  const branches = new Set((t.branches ?? []).filter(b => b.baseline && !(partId.branch(b.id) in foreign) && rule.image(b.baseline)).map(b => b.id));
  const heldRecipe = rule.tainted || !!t.privateRecipe || !!t.draftMemory?.private;
  const all = toParts(t);
  const parts: Parts = {};
  const withheld = new Set<string>();

  function shared(id: string, x: never): unknown {
    const kind = kindOf(id);
    const theirs = id in foreign && foreign[id] === hashOf(x);
    if (kind === "undo") return undefined;
    if (kind === "turn") return sharedTurn(turns.get(Number(id.slice(5)))!, x);
    if (kind === "advice") {
      const turn = turns.get(branchOf(id));
      return !turn || turn.elsewhere || rule.turn(turn) ? undefined : x;
    }
    if (kind === "top") return x;
    // Never started from a private turn, and only its place.
    if (kind === "run") return x;
    if (kind === "name") return t.nameLocal ? undefined : { name: (x as { name: string }).name };
    if (kind === "desk") {
      const { active, selections, ...desk } = omit(x as Desk, "privateRecipe");
      if (heldRecipe || t.sending?.private || (desk.branch != null && branches.has(desk.branch))) return undefined;
      const batches = new Set(t.turns.filter(y => y.batch && !rule.turn(y)).map(y => y.batch!.id));
      return {
        ...desk, ...(active && !rule.image(active) ? { active } : {}),
        ...(selections ? { selections: Object.fromEntries(Object.entries(selections).filter(([batch]) => batches.has(Number(batch)))) } : {}),
      };
    }
    if (kind === "number") return theirs || !rule.image((x as { image: string }).image) ? x : undefined;
    // All that is left belongs to a branch.
    if (branches.has(branchOf(id))) return undefined;
    if (theirs) return x;
    switch (kind) {
      case "branch": return x;
      case "left": return heldRecipe ? undefined : x;
      case "feel": case "item": return entry(x) ? x : undefined;
      case "verdict": return entry(x) && !(x as Verdict).private && !rule.image((x as Verdict).image) ? x : undefined;
      case "removed": return rule.any ? undefined : x;
      case "gone": return from((x as Superseded).turn) || !entry((x as Superseded).item) ? undefined : x;
      case "compare": case "card": {
        const c = x as Pick<Comparison, "first" | "second" | "private">;
        return c.private || rule.image(c.first) || rule.image(c.second) ? undefined : x;
      }
    }
    return undefined;
  }
  /** Whether a brief's entry may go: not one a turn that stays added, nor
   * the user's rewording of one. */
  const entry = (x: BriefItem | Verdict) => !from(x.source === "chat" ? x.turn : x.from);

  function sharedTurn(turn: Turn, x: Turn): unknown {
    if (turn.elsewhere || rule.turn(turn)) return place(x);
    const { picked, calls, open, reopens, batch, ...rest } = omit(x, "private", "elsewhere", "kept", "id");
    const before = reopens && !reopens.turn.private && !reopens.turn.kept && !from(reopens.turn.id) ? reopens : undefined;
    return {
      ...rest,
      // Picked, its comment is on its way from here: another device would ask for it too.
      ...(picked && x.reviewed ? { picked } : {}),
      ...(calls ? { calls: quiet(calls) } : {}),
      ...(open ? { open: proposal(open) } : {}),
      ...(before ? { reopens: { turn: { ...sharedTurn(before.turn, before.turn) as object, id: before.turn.id }, pending: { ...proposal(before.pending), option: 0, skipped: [], turn: before.pending.turn } } } : {}),
      ...(batch ? { batch: { ...batch, private: undefined, ...(batch.trial ? { trial: { ...batch.trial, private: undefined } } : {}) } } : {}),
    };
  }

  for (const [id, x] of Object.entries(all)) {
    const out = shared(id, x as never);
    if (out === undefined) withheld.add(id);
    else parts[id] = plain(out);
  }
  // An entry a turn that stays here took back still stands elsewhere.
  for (const b of t.branches ?? []) {
    if (branches.has(b.id)) continue;
    for (const g of b.brief.superseded ?? []) {
      const { id, ...item } = g.item;
      if (from(g.turn) && entry(g.item)) parts[partId.item(b.id, id)] = plain({ list: g.list, ...item });
    }
  }
  const pictures = new Set(Object.entries(parts).flatMap(([id, x]) => kindOf(id) === "turn" ? turnPictures(x as Turn) : []));
  return { parts, withheld, pictures };
}

/** Whether this device holds something of `t` no other can have: a private
 * turn (its place is all that went), the message box, or any part held
 * back. The brief's Undo is no loss. */
export const holdsPrivate = (t: Thread, foreign: Foreign) =>
  !!t.sending || !!t.text.trim() || !!t.staged || sharingOf(t, foreign).any
  || [...share(t, foreign).withheld].some(id => kindOf(id) !== "undo");
