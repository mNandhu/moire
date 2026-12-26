import type { LlmStatus } from "./llmApi";

/** Where the model stands for the message box: still being checked (the
 * image test can take a while; another model was just picked), the status
 * request failed, the server says it can't answer, or no connection is saved. */
export type ModelState =
  | { kind: "checking" }
  | { kind: "unknown" }
  | { kind: "unreachable"; error: string }
  | { kind: "unset" }
  | { kind: "ready" };

export function modelState(q: { data?: LlmStatus; isPending: boolean; isError: boolean; isFetching?: boolean }): ModelState {
  if (q.data) {
    if (!q.data.configured) return { kind: "unset" };
    // The answer there is is about the model before.
    if (q.data.outdated) return q.isError && !q.isFetching ? { kind: "unknown" } : { kind: "checking" };
    return q.data.ok ? { kind: "ready" } : { kind: "unreachable", error: q.data.error };
  }
  return q.isError ? { kind: "unknown" } : { kind: "checking" };
}

/** Why Send is off for the model, in plain words (null: it is not). */
export function sendBlock(s: ModelState): string | null {
  switch (s.kind) {
    case "checking": return "Checking the model…";
    case "unknown": return "Couldn't check the model";
    case "unreachable": return "The model isn't answering";
    case "unset": return "No model is set up";
    default: return null;
  }
}
