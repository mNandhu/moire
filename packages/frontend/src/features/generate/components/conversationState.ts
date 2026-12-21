import type { Feedback, ToolCall } from "@/features/llm/lib/llmApi";
import type { Change } from "@/features/llm/lib/promptChanges";
import type { GenerateForm } from "../lib/generateForm";
import { loadDraft } from "../lib/generateDraft";
import { promptTerms } from "../lib/prompt/promptOutline";
import { lockable, protectedBy, type Proposal, type Section, type Suggestion } from "./conversationLocks";

export type Turn = {
  message: string;
  reply: string;
  /** What the reply proposed: applied, or only suggested when `dismissed`. */
  changes?: Suggestion[];
  dismissed?: boolean;
  /** Not applied: the user's next message refined it instead (`dismissed`
   * too), so that answer's proposal stands in for it. */
  revised?: boolean;
  /** Changes the user unticked before applying the rest. */
  declined?: Suggestion[];
  /** Changes a lock kept out when the rest were applied. */
  held?: Suggestion[];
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
  /** When its latest turn was added (ms), else when it was started. */
  last?: number;
};
export const NEW_THREAD_NAME = "New conversation";
export function newThread(id: number, draft: GenerateForm): Thread {
  return { id, name: NEW_THREAD_NAME, draft, locks: [], turns: [], text: "", last: Date.now() };
}

/** `threads` as the list shows them: latest turn first (those saved before
 * turns were timed last, in the order they were used). */
export function byRecency(threads: Thread[]) {
  return [...threads].sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
}

/** A new thread's name, from its first answer: the written prompt's title,
 * else the message's first words up to a comma. */
export function threadName(message: string, options: Proposal[]) {
  const words = message.split(/\s+/).slice(0, 6).join(" ");
  return options[0]?.title || words.split(",")[0] || words;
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
/** The most threads kept: past it the least recently used go. */
export const MAX_THREADS = 50;

/** Threads as stored: at most `MAX_THREADS`, and what the model looked up
 * kept without what came back (it can be long, and is only for show). */
export function storedThreads(threads: Thread[]): Thread[] {
  const quiet = (calls: ToolCall[]) => calls.map(c => ({ did: c.did, got: "" }));
  return threads.slice(0, MAX_THREADS).map(t => ({
    ...t,
    turns: t.turns.map(turn => turn.calls ? { ...turn, calls: quiet(turn.calls) } : turn),
    ...(t.pending ? { pending: { ...t.pending, options: t.pending.options.map(o => ({ ...o, calls: quiet(o.calls) })) } } : {}),
  }));
}

function isQuotaError(e: unknown) {
  return e instanceof DOMException && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED"
    || e.code === 22 || e.code === 1014);
}

/** Saves the threads (most recently used first). When the store is full the
 * oldest go until the rest fit; `kept`, how many were saved. `problem`: the
 * store is full even for the current thread alone, or unavailable. */
export function saveThreads(storage: Pick<Storage, "setItem">, threads: Thread[]): { kept: number; problem?: "full" | "unavailable" } {
  let kept = storedThreads(threads);
  for (;;) {
    try {
      storage.setItem(storageKey, JSON.stringify(kept));
      return { kept: kept.length };
    } catch (e) {
      if (!isQuotaError(e)) return { kept: kept.length, problem: "unavailable" };
      if (kept.length <= 1) return { kept: kept.length, problem: "full" };
      kept = kept.slice(0, -1);
    }
  }
}

/** The edit route's answers as proposals: prompt and negative changes, and
 * each character slot that changed. */
export type EditVariant = {
  changes: Change[]; negative?: Change[]; characters: string[];
  reason?: string; reply?: string; images?: string[]; calls?: ToolCall[]; dropped?: string[];
};
export function toProposals(variants: EditVariant[], characters: string[]): Proposal[] {
  return variants.map(v => ({
    reply: v.reply || v.reason || "", title: "", dropped: v.dropped ?? [], images: v.images ?? [], calls: v.calls ?? [],
    changes: [
      ...v.changes.map(c => ({ ...c, field: "Prompt" as const })),
      ...(v.negative ?? []).map(c => ({ ...c, field: "Negative" as const })),
      ...v.characters.flatMap((after, slot) => after === characters[slot] ? [] : [{
        field: "Characters" as const, slot, before: characters[slot] ?? "", after,
      }]),
    ],
  }));
}

/** The changes of a proposal that Apply takes: ticked and not held by a lock. */
export function selectedChanges(proposal: Proposal, skipped: number[], locks: string[]) {
  return proposal.changes.filter((c, i) => !skipped.includes(i) && !protectedBy(c, locks));
}

/** The turn a proposal settles into, applied or dismissed: its words, and
 * what was applied, turned down or held by a lock. */
export function finishTurn(turn: Turn, proposal: Proposal, apply: boolean, skipped: number[], locks: string[]): Turn {
  const declined = proposal.changes.filter((c, i) => skipped.includes(i) && !protectedBy(c, locks));
  const held = proposal.changes.filter(c => protectedBy(c, locks));
  return {
    ...turn, reply: proposal.reply,
    ...(proposal.images.length ? { images: proposal.images } : {}),
    ...(proposal.calls.length ? { calls: proposal.calls } : {}),
    changes: apply ? selectedChanges(proposal, skipped, locks) : proposal.changes,
    dismissed: !apply || undefined, recipe: apply || undefined,
    ...(apply && declined.length ? { declined } : {}),
    ...(apply && held.length ? { held } : {}),
  };
}

/** `turn` with its open proposal settled by a follow-up message instead of
 * Apply or Dismiss: what it suggested, what the user had unticked. */
export function reviseTurn(turn: Turn, proposal: Proposal, skipped: number[], locks: string[]): Turn {
  const declined = proposal.changes.filter((c, i) => skipped.includes(i) && !protectedBy(c, locks));
  return {
    ...finishTurn(turn, proposal, false, skipped, locks),
    changes: selectedChanges(proposal, skipped, locks), revised: true,
    ...(declined.length ? { declined } : {}),
  };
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
    const held = list(turn.held);
    const line = [turn.message && (turn.auto ? "(Insights arrived) " : "User: ") + turn.message,
      turn.reply && "Assistant: " + turn.reply,
      turn.edits?.length && "User edited the recipe: " + turn.edits.join("; "),
      turn.images?.length && "Shown from the library: " + turn.images.join(", "),
      changes && (turn.revised ? "Assistant's suggestion, still open (not applied) when the user's next message refined it: "
        : turn.dismissed ? "User dismissed the suggestion, nothing applied: " : "User applied: ") + changes,
      declined && "User turned down: " + declined,
      held && "Held by a lock: " + held,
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
