import type { Feedback, ToolCall } from "@/features/llm/lib/llmApi";
import type { GenerateForm } from "../lib/generateForm";
import { loadDraft } from "../lib/generateDraft";
import { promptTerms } from "../lib/prompt/promptOutline";
import { lockable, type Proposal, type Section, type Suggestion } from "./conversationLocks";

export type Turn = {
  message: string;
  reply: string;
  /** A written prompt's name, for the conversation's. */
  title?: string;
  /** What the reply proposed: applied, or only suggested when `dismissed`. */
  changes?: Suggestion[];
  dismissed?: boolean;
  /** Changes the user unticked before applying the rest. */
  declined?: Suggestion[];
  /** The turn changed the recipe (applied changes, an output taken), so it
   * offers to Generate. */
  recipe?: boolean;
  /** The model's own turn on new Insights: `message` is what it was asked,
   * not shown. */
  auto?: boolean;
  /** The image an `auto` turn looked at (id). */
  about?: string;
  /** What the user changed in the recipe since the model's last turn, one
   * line per part, logged together when the next turn starts. */
  edits?: string[];
  /** Library images the reply shows (ids). */
  images?: string[];
  /** What the model looked up for the reply, and what came back. */
  calls?: ToolCall[];
  /** A batch the model has already looked at. */
  reviewed?: boolean;
  batch?: { id: number; created: number; recipe: GenerateForm };
  /** The batch's image the user picked for the model to check; viewing one
   * picks nothing. */
  picked?: string;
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
  /** The recipe as the model last knew it: what the user changes from it is
   * logged as their edits. */
  seen?: GenerateForm;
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

/** A check of the selected image as the model reads it: what it found
 * missing or off, and what it would fix. */
function insightsText(fb: Feedback) {
  const tag = (s: string) => s.replace(/_/g, " ");
  return [
    fb.summary && "Summary: " + fb.summary,
    fb.missed.length > 0 && "Prompted but not drawn as asked: " + fb.missed.map(m =>
      `${tag(m.tag)} (${m.verdict.replace(/_/g, " ")}${m.note ? ": " + m.note : ""})`).join("; "),
    fb.unwanted.length > 0 && "Unexpected: " + fb.unwanted.map(u => u.what + (u.note ? ": " + u.note : "")).join("; "),
    fb.fixes.length > 0 && "Suggested fixes: " + fb.fixes.map(f => `${f.op.replace(/_/g, " ")} ${tag(f.tag)} in ${f.where} (${f.why})`).join("; "),
    fb.matched.length > 0 && "The tagger found " + fb.matched.length + " of the prompted tags.",
  ].filter(Boolean).join("\n").slice(0, 3000);
}

export function conversationContext(t: Thread, form: GenerateForm, feedback?: Feedback, activePrompt?: string) {
  const header = [
    t.locks.length > 0 && "Locked: " + t.locks.join(", "),
    "Generation: " + [form.checkpoint, form.width + "x" + form.height, JSON.stringify(form.sampling)].join(" "),
    activePrompt && "Selected image prompt: " + activePrompt,
    feedback && "Selected image check (AI Insights):\n" + insightsText(feedback),
  ].filter(Boolean).join("\n");
  const recent: string[] = [];
  let remaining = 16000 - header.length;
  for (let i = t.turns.length - 1; i >= 0; i--) {
    const turn = t.turns[i];
    const list = (cs?: Suggestion[]) => cs?.map(c => c.field + " " + (!c.before ? "+" + c.after : !c.after ? "−" + c.before : c.before + " → " + c.after)).join(", ");
    const changes = list(turn.changes);
    const declined = list(turn.declined);
    const line = [turn.message && (turn.auto ? "(Insights arrived) " : "User: ") + turn.message,
      turn.reply && turn.reply !== "Dismissed" && "Assistant: " + turn.reply,
      turn.edits?.length && "User edited the recipe: " + turn.edits.join("; "),
      turn.images?.length && "Shown from the library: " + turn.images.join(", "),
      changes && (turn.dismissed || turn.reply === "Dismissed" ? "User dismissed the suggestion, nothing applied: " : "User applied: ") + changes,
      declined && "User turned down: " + declined,
      turn.batch && "Rendered prompt: " + turn.batch.recipe.prompt].filter(Boolean).join("\n");
    remaining -= line.length + 1;
    if (remaining < 0) break;
    recent.unshift(line);
  }
  return [header, ...recent].join("\n").slice(0, 16000);
}

const terms = (text: string) => promptTerms(text).filter(t => t.kind !== "noise").map(t => t.weight && t.weight !== 1 ? `${t.name}:${t.weight}` : t.name);

function listEdit(label: string, before: string[], after: string[]): string | null {
  const added = after.filter(x => !before.includes(x));
  const removed = before.filter(x => !after.includes(x));
  if (!added.length && !removed.length) return null;
  return `${label} ${[...added.map(x => "+" + x), ...removed.map(x => "−" + x)].join(", ")}`;
}

const was = (label: string, a: unknown, b: unknown, show = (v: unknown) => String(v ?? "default")) =>
  a === b ? null : `${label} ${show(a)} → ${show(b)}`;

/** What changed in the recipe from `before` to `after`, one line per part
 * (prompt and negative by tag, characters, LoRAs, checkpoint, size,
 * sampling, seed, workflow). Batch size, count and name are left out: the
 * model has no use for them. Pure. */
export function recipeEdits(before: GenerateForm, after: GenerateForm): string[] {
  const seed = (f: GenerateForm) => f.seed.mode === "fixed" && f.seed.value != null ? String(f.seed.value) : "random";
  const negative = (f: GenerateForm) => terms([f.negativePreset?.text, f.negative].filter(Boolean).join(", "));
  const sampling = (Object.keys({ ...before.sampling, ...after.sampling }) as (keyof GenerateForm["sampling"])[])
    .map(k => was(k[0].toUpperCase() + k.slice(1), before.sampling[k], after.sampling[k]));
  return [
    listEdit("Prompt", terms(before.prompt), terms(after.prompt)),
    listEdit("Negative", negative(before), negative(after)),
    listEdit("Characters", before.characters, after.characters),
    listEdit("LoRAs", before.loras.map(l => l.name), after.loras.map(l => l.name)),
    // From unset, a default the page filled in, not the user's pick.
    before.workflow ? was("Workflow", before.workflow, after.workflow) : null,
    before.checkpoint ? was("Checkpoint", before.checkpoint, after.checkpoint) : null,
    was("Size", `${before.width}×${before.height}`, `${after.width}×${after.height}`),
    ...sampling,
    was("Seed", seed(before), seed(after)),
  ].filter((x): x is string => !!x);
}
