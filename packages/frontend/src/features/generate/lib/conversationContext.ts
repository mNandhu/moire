/** The conversation as text for the model: its history, and what holds now. */

import type { Feedback } from "@/features/llm/lib/llmApi";
import { weightChange } from "@/features/llm/lib/promptChanges";
import type { Suggestion } from "./conversationLocks";
import type { Thread, Turn } from "./conversationState";
import type { GenerateForm } from "./generateForm";
import { listEdit, terms } from "./recipeEdits";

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

/** The most the request's conversation takes (the backend's limit). */
const CONTEXT_MAX = 16000;
/** The most one turn takes in full: a longer one is cut. */
const TURN_MAX = 2500;
/** The latest turns, kept in full whatever their length (cut to share the
 * room when they must be). The open proposal is the last of them. */
const RECENT = 3;
/** Older turns go into the summary this many at a time, so the start of
 * the history stays the same from one request to the next (what a
 * provider's prompt cache reuses). */
const BLOCK = 8;
/** The most the summary of earlier turns takes. */
const SUMMARY_MAX = 3000;

const clip = (text: string, max: number) => text.length > max ? text.slice(0, Math.max(0, max - 1)) + "…" : text;
const changeList = (cs?: Suggestion[]) => cs?.map(c => c.field + " " + (weightChange(c) ?? (!c.before ? "+" + c.after : !c.after ? "−" + c.before : c.before + " → " + c.after))).join(", ");
/** A library image as the model reads it: its file name (the id is the
 * library and the whole path, and the model can't use it again). */
const imageName = (id: string) => id.split(/[\\/:]/).pop() || id;

/** What a batch rendered: the prompt in full, or after an earlier batch,
 * only what changed from it. */
function rendered(prompt: string, before: string | undefined) {
  if (before === undefined) return "Rendered prompt: " + clip(prompt, 1500);
  return listEdit("Rendered the last batch's prompt with", terms(before), terms(prompt)) ?? "Rendered the same prompt as the last batch";
}

/** What the assistant said, as the model reads it. One that was given the
 * user's Scores may word them, and the next request can go to a provider that
 * isn't: only what it was about. */
const replyText = (turn: Turn) => !turn.reply ? undefined : !turn.advice?.scored ? turn.reply
  : `(compared ${[turn.advice.current, turn.advice.other].flatMap(s => s ? [s.name] : []).join(" and ")} on this prompt)`;

/** A turn in full, as the model reads it. `before`, the prompt of the
 * batch before (in the lines given). */
function turnText(turn: Turn, before?: string) {
  const changes = changeList(turn.changes);
  const declined = changeList(turn.declined);
  const held = changeList(turn.held);
  return clip([turn.message && (turn.auto ? "(Insights arrived) " : "User: ") + turn.message + (turn.attachments ? ` (with ${turn.attachments.length > 1 ? `${turn.attachments.length} images` : "an image"} attached, shown then only)` : ""),
    !turn.changes && turn.reply && "Assistant: " + replyText(turn),
    turn.edits?.length && "User edited the recipe: " + turn.edits.join("; "),
    turn.images?.length && "Shown from the library: " + turn.images.map(imageName).join(", "),
    changes && (turn.revised ? "Assistant's suggestion, still open (not applied) when the user's next message refined it: "
      : turn.dismissed ? "User dismissed the suggestion, nothing applied: " : "User applied: ") + changes,
    declined && "User turned down (leave out, and don't suggest again unless they ask): " + declined,
    held && "Held by a lock: " + held,
    turn.batch && rendered(turn.batch.recipe.prompt, before)].filter(Boolean).join("\n"), TURN_MAX);
}

/** A turn in one short line, for the summary of earlier ones. */
function briefText(turn: Turn) {
  const said = turn.message && !turn.auto ? "User: " + clip(turn.message, 120)
    : turn.edits?.length ? "User edited the recipe: " + clip(turn.edits.join("; "), 120)
    : turn.batch ? "Rendered a batch"
    : !turn.changes && turn.reply ? "Assistant: " + clip(replyText(turn)!, 120) : "";
  const changes = changeList(turn.changes);
  const outcome = changes && (turn.revised ? "refined: " : turn.dismissed ? "dismissed: " : "applied: ") + clip(changes, 120);
  const declined = changeList(turn.declined);
  return "- " + [said, outcome, declined && "turned down: " + clip(declined, 120)].filter(Boolean).join("; ");
}

/** The turns that no longer fit in full, a line each, the oldest first
 * (where the user's lasting wishes tend to be). */
function earlier(turns: Turn[]) {
  if (!turns.length) return "";
  const lines = [`Earlier turns, in short (${turns.length}):`];
  let size = lines[0].length;
  for (const [i, turn] of turns.entries()) {
    const line = briefText(turn);
    if (size + line.length + 1 > SUMMARY_MAX - 40) {
      lines.push(`- and ${turns.length - i} more`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join("\n");
}

/** `turns` from `start` in full, each batch's prompt against the batch
 * before it there (the first one there in full). */
function fullTurns(turns: Turn[], start: number) {
  let prompt: string | undefined;
  return turns.slice(start).map(turn => {
    const line = turnText(turn, prompt);
    if (turn.batch) prompt = turn.batch.recipe.prompt;
    return line;
  });
}

const lengthOf = (lines: string[]) => lines.reduce((n, l) => n + l.length + 1, 0);

/** The conversation's turns in `room` characters: the latest in full, and
 * when they don't all fit, the earlier ones summarized, a block at a time.
 * A long turn is cut, never the end of the walk. */
function historyText(turns: Turn[], room: number) {
  const last = Math.max(0, turns.length - RECENT);
  let start = 0;
  const fits = () => earlier(turns.slice(0, start)).length + 1 + lengthOf(fullTurns(turns, start)) <= room;
  while (start < last && !fits()) start = Math.min(start + BLOCK, last);
  const summary = earlier(turns.slice(0, start));
  let kept = fullTurns(turns, start);
  const left = room - (summary ? summary.length + 1 : 0);
  // The latest turns alone are too long: each gets an even share.
  if (lengthOf(kept) > left) kept = kept.map(l => clip(l, Math.floor(left / kept.length) - 1));
  return [summary, ...kept].filter(Boolean).join("\n");
}

/** Whether `turn` is in the history the model reads. */
export const inHistory = (turn: Turn) => !turn.private && !turn.reference && !turn.usedMemories?.length;

/** The conversation as the model reads it: the history first, which only
 * grows, then what changes from one request to the next (locks, settings,
 * the selected image and its check), so the start can be reused. */
export function conversationContext(t: Pick<Thread, "locks" | "turns">, form: GenerateForm, feedback?: Feedback, activePrompt?: string) {
  const now = ["Now:",
    t.locks.length > 0 && "Locked: " + t.locks.join(", "),
    "Generation: " + [form.checkpoint, form.width + "x" + form.height, JSON.stringify(form.sampling)].join(" "),
    activePrompt && "Selected image prompt: " + clip(activePrompt, 3000),
    feedback && "Selected image check (AI Insights):\n" + insightsText(feedback),
  ].filter(Boolean).join("\n");
  const history = historyText(t.turns.filter(inHistory), CONTEXT_MAX - now.length - 1);
  return (history ? history + "\n" + now : now).slice(0, CONTEXT_MAX);
}
