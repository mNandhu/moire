import { quiet, turnAt, type Thread, type Turn } from "./conversationState";

/** The turn whose proposal is open: the last one, unless another device
 * added turns since. Pure. */
export const pendingTurn = (t: Pick<Thread, "turns" | "pending">): Turn | undefined =>
  t.pending && (t.turns.find(x => x.id != null && x.id === t.pending!.turn) ?? t.turns[t.turns.length - 1]);

/** The open proposal of `t` and its turn as they are, for the turn a new
 * message adds to keep (`Turn.reopens`); none open, undefined. Pure. */
export function reopening(t: Thread): Turn["reopens"] {
  const turn = pendingTurn(t);
  if (!t.pending || !turn) return undefined;
  return {
    turn: turn.calls ? { ...turn, calls: quiet(turn.calls) } : turn,
    pending: { ...t.pending, options: t.pending.options.map(o => ({ ...o, calls: quiet(o.calls) })) },
  };
}

/** `turns` with what only the newest turn needs left off the rest. Pure. */
export function withoutReopens(turns: Turn[]): Turn[] {
  return turns.map(x => x.reopens ? { ...x, reopens: undefined } : x);
}

/** Turn `id` (the last message) taken back to the box with its image, the answer to it
 * dropped. A proposal its message settled opens again as it was, its turn
 * last again (the proposal follows it). Pure. */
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
  if (!reopens || at < 0) return { text: message, staged, ...(draftMemory ? { draftMemory } : {}), pending: undefined, turns: before };
  return {
    text: message, staged, ...(draftMemory ? { draftMemory } : {}), pending: reopens.pending,
    turns: [...before.slice(0, at), ...before.slice(at + 1), reopens.turn],
  };
}
