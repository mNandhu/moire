/** A conversation as parts, each under an id that means the same on every
 * device (docs/dev/llm-integration-plan.md, "Conversations on every
 * device"): what is saved, sent and merged is a part, never the whole.
 * Everything here is the thread as this device has it, private turns
 * included; `threadShare` says what of it may leave. Pure. */

import { NEW_THREAD_NAME, readTurnTrial, withTurnIds, type Desk, type Pending, type Thread, type Turn } from "./conversationState";
import { restore } from "./generateDraft";
import { pendingTurn } from "./conversationTurns";
import { BRIEF_LISTS, distinct, prunedBriefs, readBranches, type Branch, type Brief, type BriefItem, type BriefList, type Verdict } from "./brief";
import { readAdvice } from "@/features/llm/lib/advice";
import { readCards } from "./compare";
import { canonical, hashOf, omit } from "./ids";
import type { GenerateForm } from "./generateForm";
import { readAttachments } from "./pictures";
import { readRuns } from "./runs";
import { readComparisons } from "./trials";

export type Parts = Record<string, unknown>;

/** `x` as it is once sent and read back: nothing undefined. */
export const plain = <T>(x: T): T => JSON.parse(canonical(x)) as T;

const pair = (c: { branch: number; first: string; second: string }) => `${c.branch}:${hashOf([c.first, c.second].sort())}`;

export const partId = {
  turn: (id: number) => `turn:${id}`,
  /** The checkpoints compared for turn `id`'s answer. */
  advice: (id: number) => `advice:${id}`,
  number: (n: number) => `number:${n}`,
  branch: (id: number) => `branch:${id}`,
  left: (branch: number) => `left:${branch}`,
  /** One of the feels said: each turn's its own, the user's one. The one
   * that stands is told from them (`fromParts`), so two devices each adding
   * one lose neither, and one held back leaves the others what they had. */
  feel: (branch: number, x: BriefItem) => `feel:${branch}:${x.source === "chat" ? x.turn : "user"}`,
  item: (branch: number, id: number) => `item:${branch}:${id}`,
  /** The same for verdicts, each of the user's its own. */
  verdict: (branch: number, x: Verdict) => `verdict:${branch}:${x.source === "chat" ? x.turn : `u${x.id}`}`,
  gone: (branch: number, id: number) => `gone:${branch}:${id}`,
  removed: (branch: number, text: string) => `removed:${branch}:${hashOf(text)}`,
  compare: (c: { branch: number; first: string; second: string }) => `compare:${pair(c)}`,
  card: (c: { branch: number; first: string; second: string }) => `card:${pair(c)}`,
  /** A run started here: its place in the log. The server has the rest. */
  run: (id: string) => `run:${id}`,
  /** Never sent: the brief before the user's last edit, for one Undo. */
  undo: (branch: number) => `undo:${branch}`,
};
/** A part's kind, and the branch of a brief's part (the turn of an `advice`). */
export const kindOf = (id: string) => id.split(":")[0];
export const branchOf = (id: string) => Number(id.split(":")[1]);

/** The recipe as Private turn marks it: what of it can hold words. */
export const recipeKey = (form: GenerateForm) => hashOf({ ...form, name: null, count: 0, perRequest: 0 });
/** Whether the recipe holds what was put in it while Private turn was on.
 * Not known what it was when turned on, it may. */
const privateDesk = (t: Thread) => !!t.privateRecipe
  || (!!t.draftMemory?.private && t.draftMemory.recipe !== recipeKey(t.draft));

/** The desk with what makes it private: whoever reads it from this
 * browser's store (another tab) keeps it as private as it is here. */
export const deskOf = (t: Thread): Desk => ({
  draft: t.draft, seen: t.seen, locks: t.locks, active: t.active, selections: t.selections, branch: t.branch,
  privateRecipe: privateDesk(t) || undefined,
});

export function toParts(t: Thread): Parts {
  const parts: Parts = { desk: deskOf(t) };
  if (t.name !== NEW_THREAD_NAME) parts.name = { name: t.name, local: t.nameLocal };
  const top = Math.max(t.top ?? 0, ...Object.values(t.numbers ?? {}));
  if (top) parts.top = { n: top };
  for (const [image, n] of Object.entries(t.numbers ?? {})) parts[partId.number(n)] = { image };
  const open = pendingTurn(t);
  for (const { id, advice, ...turn } of withTurnIds(t.turns)) {
    if (advice) parts[partId.advice(id!)] = advice;
    parts[partId.turn(id!)] = open?.id === id && t.pending ? { ...turn, open: t.pending } : turn;
  }
  for (const b of t.branches ?? []) {
    parts[partId.branch(b.id)] = { baseline: b.baseline, parent: b.parent, created: b.created };
    if (b.draft) parts[partId.left(b.id)] = { draft: b.draft };
    if (b.undo) parts[partId.undo(b.id)] = b.undo;
    for (const x of [...(b.brief.previousFeel ?? []), ...(b.brief.feel ? [b.brief.feel] : [])]) parts[partId.feel(b.id, x)] = x;
    for (const list of BRIEF_LISTS) for (const { id, ...item } of b.brief[list]) parts[partId.item(b.id, id)] = { list, ...item };
    for (const v of [...(b.brief.previousVerdicts ?? []), ...b.brief.verdicts]) parts[partId.verdict(b.id, v)] = v;
    for (const g of b.brief.superseded ?? []) parts[partId.gone(b.id, g.item.id)] = g;
    for (const text of b.brief.removed ?? []) parts[partId.removed(b.id, text)] = { text };
  }
  for (const c of t.comparisons ?? []) parts[partId.compare(c)] = c;
  for (const c of t.compares ?? []) parts[partId.card(c)] = c;
  for (const { id, ...r } of t.runs ?? []) parts[partId.run(id)] = r;
  return plain(parts);
}

/** `items` in the order they had (`before`, their keys), those not there
 * then after them by `rank`. */
function arranged<T>(items: T[], key: (x: T) => string, before: string[], rank: (x: T) => number): T[] {
  const at = new Map(before.map((k, i) => [k, i]));
  return [...items].sort((a, b) => (at.get(key(a)) ?? Infinity) - (at.get(key(b)) ?? Infinity) || rank(a) - rank(b)
    // Infinity less Infinity is no number: both are new.
    || (at.has(key(a)) ? 0 : rank(a) - rank(b)));
}

type Raw = Record<string, unknown>;
const isRaw = (x: unknown): x is Raw => !!x && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown) => typeof x === "string" ? x : "";

function readTurn(id: number, raw: Raw): Turn {
  if (raw.private === true && raw.message === undefined) {
    return { id, order: raw.order as number, message: "", reply: "", private: true, elsewhere: true };
  }
  const turn = { ...raw, id, message: text(raw.message), reply: text(raw.reply) } as Turn;
  if (turn.batch && !isRaw(turn.batch.recipe)) delete turn.batch;
  delete (turn as Raw).attachment;
  turn.attachments = readAttachments(raw.attachments ?? raw.attachment);
  if (!turn.attachments) delete turn.attachments;
  if (turn.open && (!Array.isArray(turn.open.options) || !turn.open.options.length || !isRaw(turn.open.base))) delete turn.open;
  return readTurnTrial(turn);
}

export function readDesk(raw: unknown): Desk | undefined {
  if (!isRaw(raw) || !isRaw(raw.draft)) return undefined;
  const form = (x: unknown) => restore(x as Thread["draft"]);
  return {
    draft: form(raw.draft), seen: isRaw(raw.seen) ? form(raw.seen) : undefined,
    locks: Array.isArray(raw.locks) ? raw.locks.filter(l => typeof l === "string") : [],
    active: typeof raw.active === "string" ? raw.active : undefined,
    selections: isRaw(raw.selections) ? raw.selections as Record<number, string> : undefined,
    branch: typeof raw.branch === "number" ? raw.branch : undefined,
    privateRecipe: raw.privateRecipe === true || undefined,
  };
}

/** The thread `parts` make: `was`, as it stood, gives what no part holds
 * (the message box, what is on its way) and the order lists had. */
export function fromParts(parts: Parts, was: Thread): Thread {
  const of = (kind: string) => Object.entries(parts).filter(([id, x]) => kindOf(id) === kind && isRaw(x)) as [string, Raw][];
  const turns = withTurnIds(of("turn").map(([id, x]) => {
    const turn = readTurn(Number(id.slice(5)), x);
    const advice = turn.elsewhere ? undefined : readAdvice(parts[partId.advice(turn.id!)]);
    return advice ? { ...turn, advice } : turn;
  })
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id! - b.id!));

  // One proposal at a time is worked on: the one that was, else the latest.
  const open = turns.find(t => t.open && t.id === was.pending?.turn) ?? [...turns].reverse().find(t => t.open);
  let pending: Pending | undefined;
  if (open?.open) {
    const same = open.id === was.pending?.turn ? was.pending : undefined;
    const option = same?.option ?? open.open.option ?? 0;
    pending = {
      options: open.open.options, base: open.open.base, turn: open.id,
      option: open.open.options[option] ? option : 0, skipped: same?.skipped ?? open.open.skipped ?? [],
    };
  }

  /** Oldest first, by the turns that said them: the last one stands, and
   * the user's own over any. */
  const place = new Map(turns.map((t, i) => [t.id, i]));
  const inTurn = <T extends BriefItem | Verdict>(items: T[]) => {
    const at = (x: T) => x.source === "chat" ? place.get(x.turn) ?? -1 : Infinity;
    return [...items].sort((a, b) => at(a) === at(b) ? a.id - b.id : at(a) - at(b));
  };

  const wasBranches = new Map((was.branches ?? []).map(b => [b.id, b]));
  const brief = (branch: number): Raw => {
    const own = (kind: string) => of(kind).filter(([id]) => branchOf(id) === branch).map(([, x]) => x);
    const old = wasBranches.get(branch)?.brief;
    const feels = inTurn(own("feel") as unknown as BriefItem[]);
    const judged = inTurn(own("verdict") as unknown as Verdict[]);
    const standing = new Map(judged.map(v => [v.image, v]));
    const before = judged.filter(v => standing.get(v.image) !== v);
    const items = of("item").filter(([id]) => branchOf(id) === branch).map(([id, x]) => ({ ...x, id: Number(id.split(":")[2]) }) as unknown as BriefItem & { list: BriefList });
    return {
      feel: feels[feels.length - 1],
      ...Object.fromEntries(BRIEF_LISTS.map(list => [list, arranged(items.filter(i => i.list === list).map(i => omit(i, "list") as BriefItem),
        i => String(i.id), old?.[list].map(i => String(i.id)) ?? [], i => i.id)])),
      verdicts: arranged([...standing.values()], v => String(v.id), old?.verdicts.map(v => String(v.id)) ?? [], v => v.id),
      removed: arranged(own("removed").map(x => text(x.text)).filter(Boolean), x => x, old?.removed ?? [], () => 0),
      ...(feels.length > 1 ? { previousFeel: feels.slice(0, -1) } : {}),
      ...(before.length ? { previousVerdicts: before } : {}),
      superseded: arranged(own("gone") as unknown as NonNullable<Brief["superseded"]>, g => String(g.item?.id),
        old?.superseded?.map(g => String(g.item.id)) ?? [], g => g.item?.id ?? 0),
    };
  };
  const branches = readBranches(arranged(of("branch").map(([id, x]) => ({ ...x, id: Number(id.slice(7)) }) as unknown as Branch),
    b => String(b.id), (was.branches ?? []).map(b => String(b.id)), b => b.id === 0 ? -1 : b.created)
    .map(b => ({ ...b, draft: (parts[partId.left(b.id)] as Raw | undefined)?.draft, undo: parts[partId.undo(b.id)], brief: brief(b.id) })), restore)
    ?.map(b => {
      // Empty lists nobody had: left out, as a brief starts.
      const { removed, superseded, ...rest } = distinct(b.brief);
      return { ...b, brief: { ...rest, ...(removed?.length ? { removed } : {}), ...(superseded?.length ? { superseded } : {}) } };
    });

  const desk = readDesk(parts.desk) ?? deskOf(was);
  const name = isRaw(parts.name) ? parts.name : undefined;
  const numbers = Object.fromEntries(of("number").filter(([, x]) => typeof x.image === "string").map(([id, x]) => [x.image as string, Number(id.slice(7))]));
  const top = isRaw(parts.top) ? Number(parts.top.n) || 0 : 0;
  return prunedBriefs({
    ...was, ...desk, locks: desk.locks,
    branch: branches?.some(b => b.id === desk.branch) ? desk.branch : undefined,
    name: text(name?.name) || NEW_THREAD_NAME, nameLocal: name?.local === true || undefined,
    turns: turns.map(t => t !== open || !pending ? t : omit(t, "open")),
    pending, numbers: Object.keys(numbers).length ? numbers : undefined, top: top || undefined, branches,
    comparisons: readComparisons(arranged(of("compare").map(([, x]) => x), x => String(x.id), (was.comparisons ?? []).map(c => c.id), x => Number(x.at) || 0)),
    compares: readCards(arranged(of("card").map(([, x]) => x), x => String(x.id), (was.compares ?? []).map(c => c.id), () => 0)),
    runs: readRuns(of("run").map(([id, x]) => ({ ...x, id: id.slice(4) }))),
  });
}
