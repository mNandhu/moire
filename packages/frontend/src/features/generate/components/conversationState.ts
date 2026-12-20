import type { GenerateForm } from "../lib/generateForm";
import { loadDraft } from "../lib/generateDraft";
import { lockable, type Proposal, type Section, type Suggestion } from "./conversationLocks";

export type Turn = {
  message: string;
  reply: string;
  changes?: Suggestion[];
  batch?: { id: number; created: number; recipe: GenerateForm };
};
export type Thread = {
  id: number;
  name: string;
  draft: GenerateForm;
  text: string;
  locks: string[];
  turns: Turn[];
  active?: string;
  selections?: Record<number, string>;
  follow?: number;
  pending?: { options: Proposal[]; base: GenerateForm; option: number; skipped: number[] };
};
export function newThread(id: number, draft: GenerateForm): Thread {
  return { id, name: "New conversation", draft, locks: [], turns: [], text: "" };
}

export const storageKey = "moire.generate.conversations.v1";
export function readThreads(form: GenerateForm): Thread[] {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (Array.isArray(saved) && saved.length && saved.every(t => t && Array.isArray(t.turns) && Array.isArray(t.locks))) {
      // Only tags and the sections a proposal can change take a lock.
      const held = (key: string) => key.startsWith("tag:") || lockable.includes(key as Section);
      return saved.map(t => ({ ...t, locks: t.locks.filter(held), draft: restore(t.draft) }));
    }
  } catch { /* Storage unavailable. The editor still works in memory. */ }
  return [newThread(1, form)];
}
export function restore(form: GenerateForm) {
  return loadDraft({ getItem: () => JSON.stringify(form) });
}

export function conversationContext(t: Thread, form: GenerateForm, feedback?: string, activePrompt?: string) {
  const header = [
    t.locks.length > 0 && "Locked: " + t.locks.join(", "),
    "Generation: " + [form.checkpoint, form.width + "x" + form.height, JSON.stringify(form.sampling)].join(" "),
    activePrompt && "Selected image prompt: " + activePrompt,
    feedback && "Selected image feedback: " + feedback.slice(0, 1500),
  ].filter(Boolean).join("\n");
  const recent: string[] = [];
  let remaining = 16000 - header.length;
  for (let i = t.turns.length - 1; i >= 0; i--) {
    const turn = t.turns[i];
    if (turn.reply === "Dismissed") continue;
    const line = [turn.message && "User: " + turn.message, turn.reply && "Assistant: " + turn.reply,
      turn.changes?.map(c => c.field + " " + c.before + " → " + c.after).join(", "),
      turn.batch && "Rendered prompt: " + turn.batch.recipe.prompt].filter(Boolean).join("\n");
    remaining -= line.length + 1;
    if (remaining < 0) break;
    recent.unshift(line);
  }
  return [header, ...recent].join("\n").slice(0, 16000);
}
