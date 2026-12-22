import { finishTurn, quiet, reviseTurn, turnAt, type Pending, type Thread, type Turn } from "./conversationState";

/** The turn whose proposal is open: the last one, unless another device
 * added turns since. Pure. */
export const pendingTurn = (t: Pick<Thread, "turns" | "pending">): Turn | undefined =>
  t.pending && (t.turns.find(x => x.id != null && x.id === t.pending!.turn) ?? t.turns[t.turns.length - 1]);

const withoutOpen = ({ open: _open, ...turn }: Turn): Turn => turn;

/** The proposal turn `id` still has open: the one worked on, or one set
 * aside when another device's took its place. */
function openAt(t: Pick<Thread, "turns" | "pending">, id: number | undefined): { turn: Turn; pending: Pending } | undefined {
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

/** `turns` with what only the newest turn needs left off the rest. Pure. */
export function withoutReopens(turns: Turn[]): Turn[] {
  return turns.map(x => x.reopens ? { ...x, reopens: undefined } : x);
}

/** Turn `id` (the last message) taken back to the box with its image, the answer to it
 * dropped. A proposal its message settled opens again as it was, its turn
 * last again (the proposal follows it), unless another device applied it
 * since. Pure. */
export function takeBack(t: Thread, id: number): Partial<Thread> {
  const i = turnAt(t.turns, id);
  if (i < 0) return {};
  const { message, reopens, private: privateTurn, ignoredMemories, attachment: staged } = t.turns[i];
  const draftMemory = privateTurn || ignoredMemories?.length || t.draftMemory ? {
    private: privateTurn || t.draftMemory?.private,
    ignoreMemories: [...new Set([...(ignoredMemories ?? []), ...(t.draftMemory?.ignoreMemories ?? [])])].slice(0, 100),
  } : undefined;
  // Only that turn: another device may have added one after it.
  const before = t.turns.filter((_, x) => x !== i);
  const at = turnAt(before, reopens?.turn.id);
  const applied = at >= 0 && !!before[at].recipe && !before[at].dismissed;
  const back = reopens && at >= 0 && !applied ? reopens : undefined;
  return {
    text: message, staged, ...(draftMemory ? { draftMemory } : {}),
    ...withPending(t, back ? [...before.slice(0, at), ...before.slice(at + 1), back.turn] : before, back?.pending, [id, back?.turn.id]),
  };
}
