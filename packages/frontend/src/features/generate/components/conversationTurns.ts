import { MAX_ATTACHED, sameAttachment, type Attachment } from "../lib/pictures";
import { finishTurn, quiet, reviseTurn, turnAt, type Pending, type Thread, type Turn } from "./conversationState";

/** The turn whose proposal is open: the last one, unless another device
 * added turns since. Pure. */
export const pendingTurn = (t: Pick<Thread, "turns" | "pending">): Turn | undefined =>
  t.pending && (t.turns.find(x => x.id != null && x.id === t.pending!.turn) ?? t.turns[t.turns.length - 1]);

const withoutOpen = ({ open: _open, ...turn }: Turn): Turn => turn;

/** The proposal turn `id` still has open: the one worked on, or one set
 * aside when another device's took its place. */
export function openAt(t: Pick<Thread, "turns" | "pending">, id: number | undefined): { turn: Turn; pending: Pending } | undefined {
  const now = pendingTurn(t);
  if (t.pending && now && now.id === id) return { turn: withoutOpen(now), pending: t.pending };
  const turn = t.turns[turnAt(t.turns, id)];
  return turn?.open && { turn: withoutOpen(turn), pending: { ...turn.open, option: turn.open.option ?? 0, skipped: turn.open.skipped ?? [], turn: turn.id } };
}

/** The proposal of `t` turn `id` has open, and the turn, as they are, for
 * the turn a new message adds to keep (`Turn.reopens`); none, undefined. Pure. */
export function reopening(t: Thread, id: number | undefined): Turn["reopens"] {
  const at = openAt(t, id);
  return at && {
    turn: at.turn.calls ? { ...at.turn, calls: quiet(at.turn.calls) } : at.turn,
    pending: { ...at.pending, options: at.pending.options.map(o => ({ ...o, calls: quiet(o.calls) })) },
  };
}

/** `t`'s turns with the proposal turn `id` has open settled by the message
 * sent over it: as refined (the model reads it so, and the answer's
 * proposal replaces it), else, the answer proposing nothing, as dismissed.
 * One settled elsewhere since, or any other, stays as it is. Pure. */
export function settledBy(t: Pick<Thread, "turns" | "pending" | "locks">, id: number | undefined, refined = true, locks = t.locks): Turn[] {
  const at = openAt(t, id);
  const said = at?.pending.options[at.pending.option];
  if (!at || !said) return t.turns;
  const done = refined ? reviseTurn(at.turn, said, at.pending.skipped, locks) : finishTurn(at.turn, said, false, at.pending.skipped, locks);
  return t.turns.map(x => x.id === at.turn.id ? done : x);
}

/** `turns` with the proposal worked on (`t.pending`) set aside on its own
 * turn, for another to take its place. Pure. */
const setAside = (t: Pick<Thread, "turns" | "pending">, turns: Turn[]): Turn[] => {
  const of = pendingTurn(t);
  return turns.map(x => of && x.id === of.id ? { ...x, open: t.pending } : x);
};

/** `turns`, the next of `t`, and the proposal to work on: `next`, any
 * other than those of `over` set aside for it, else that other. Pure. */
export function withPending(t: Thread, turns: Turn[], next: Pending | undefined, over: (number | undefined)[]): Pick<Thread, "turns" | "pending"> {
  const other = t.pending && !over.includes(pendingTurn(t)?.id);
  return next ? { turns: other ? setAside(t, turns) : turns, pending: next } : { turns, pending: other ? t.pending : undefined };
}

/** `turns` with what only the newest turn needs left off the rest, but for
 * `open`, the one (id) whose proposal a plain reply left open. Pure. */
export function withoutReopens(turns: Turn[], open?: number): Turn[] {
  return turns.map(x => x.reopens && (open == null || x.id !== open) ? { ...x, reopens: undefined } : x);
}

/** `t` as it was before turn `id` was asked, to ask it again or take it
 * back: without it, the proposal its message settled open again (`again`)
 * unless another device applied it since. `over`, the turn whose proposal
 * the message is over then; `at`, where turn `id` was. Pure. */
export function before(t: Thread, id: number): Pick<Thread, "turns" | "pending"> & { over?: number; at: number; again: boolean } {
  const at = turnAt(t.turns, id);
  if (at < 0) return { turns: t.turns, pending: t.pending, at: t.turns.length, again: false };
  // Only that turn: another device may have added one after it.
  const turns = t.turns.filter((_, i) => i !== at);
  const { reopens } = t.turns[at];
  const was = turns[turnAt(turns, reopens?.turn.id)];
  if (reopens && was && (!was.recipe || was.dismissed)) {
    const over = was.id;
    return { ...withPending(t, turns.map(x => x === was ? reopens.turn : x), { ...reopens.pending, turn: over }, [id, over]), over, at, again: true };
  }
  const open = pendingTurn(t);
  return {
    ...withPending(t, turns, undefined, [id]), at, again: false,
    // A plain reply left the one before it open: it was over that one.
    over: open && !reopens && t.turns.indexOf(open) < at ? open.id : undefined,
  };
}

/** Where the first message after turn `id` is; none, undefined. Pure. */
export function nextMessage(turns: Turn[], id: number | undefined): number | undefined {
  const at = turnAt(turns, id);
  const next = at < 0 ? -1 : turns.findIndex((t, i) => i > at && !!t.message);
  return next < 0 ? undefined : next;
}

/** `turns` and then `notes`, with turn `id`, whose proposal waits, last of
 * all; it keeps its place once a message came after it (a question, which
 * reads after what it asks about). Pure. */
export function withOpenLast(turns: Turn[], id: number | undefined, notes: Turn[] = []): Turn[] {
  const at = turnAt(turns, id);
  if (at < 0 || nextMessage(turns, id) != null) return [...turns, ...notes];
  return [...turns.filter((_, i) => i !== at), ...notes, turns[at]];
}

/** `message` and its images put in the box, over what is typed and staged
 * there already, which stays. Pure. */
export function inBox(t: Pick<Thread, "text" | "staged">, message: string, images?: Attachment[]): Pick<Thread, "text" | "staged"> {
  const typed = t.text.trim();
  const all = (t.staged ?? []).filter(a => !images?.some(x => sameAttachment(x, a)));
  const staged = [...(images ?? []), ...all].slice(0, MAX_ATTACHED);
  return {
    text: !typed || message.split("\n").includes(typed) ? message : `${message}\n${typed}`,
    staged: staged.length ? staged : undefined,
  };
}

/** Turn `id` (the last message) taken back to the box with its image, the answer to it
 * dropped. A proposal its message settled opens again as it was, its turn
 * last again but for questions asked since, unless another device applied it
 * since. Pure. */
export function takeBack(t: Thread, id: number): Partial<Thread> {
  const i = turnAt(t.turns, id);
  if (i < 0) return {};
  const { message, private: privateTurn, ignoredMemories, attachments } = t.turns[i];
  const draftMemory = privateTurn || ignoredMemories?.length || t.draftMemory ? {
    private: privateTurn || t.draftMemory?.private,
    ignoreMemories: [...new Set([...(ignoredMemories ?? []), ...(t.draftMemory?.ignoreMemories ?? [])])].slice(0, 100),
  } : undefined;
  const was = before(t, id);
  return {
    ...inBox(t, message, attachments), ...(draftMemory ? { draftMemory } : {}),
    pending: was.pending, turns: was.again ? withOpenLast(was.turns, was.over) : was.turns,
  };
}
