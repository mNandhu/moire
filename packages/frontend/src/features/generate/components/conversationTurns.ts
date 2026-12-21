import type { ToolCall } from "@/features/llm/lib/llmApi";
import type { Thread, Turn } from "./conversationState";

/** What a lookup brought back, dropped: kept only to show, and long. */
const quiet = (calls: ToolCall[]) => calls.map(c => ({ did: c.did, got: "" }));

/** The open proposal of `t` and its turn as they are, for the turn a new
 * message adds to keep (`Turn.reopens`); none open, undefined. Pure. */
export function reopening(t: Thread): Turn["reopens"] {
  const at = t.turns.length - 1;
  if (!t.pending || at < 0) return undefined;
  const turn = t.turns[at];
  return {
    at, turn: turn.calls ? { ...turn, calls: quiet(turn.calls) } : turn,
    pending: { ...t.pending, options: t.pending.options.map(o => ({ ...o, calls: quiet(o.calls) })) },
  };
}

/** `turns` with what only the newest turn needs left off the rest. Pure. */
export function withoutReopens(turns: Turn[]): Turn[] {
  return turns.map(x => x.reopens ? { ...x, reopens: undefined } : x);
}

/** Turn `i` (the last message) taken back to the box, the answer to it
 * dropped. A proposal its message settled opens again as it was, its turn
 * last again (Apply and Dismiss settle the last turn). Pure. */
export function takeBack(t: Thread, i: number): Partial<Thread> {
  const { message, reopens } = t.turns[i];
  const before = t.turns.slice(0, i);
  if (!reopens || reopens.at >= before.length) return { text: message, pending: undefined, turns: before };
  return {
    text: message, pending: reopens.pending,
    turns: [...before.slice(0, reopens.at), ...before.slice(reopens.at + 1), reopens.turn],
  };
}
