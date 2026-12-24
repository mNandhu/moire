import type { Advice } from "@/features/llm/lib/advice";
import type { Feedback, ToolCall } from "@/features/llm/lib/llmApi";
import { castChanges, weightChange, type Change } from "@/features/llm/lib/promptChanges";
import type { GenerateForm } from "../lib/generateForm";
import { wornTags } from "@/features/characters/lib/outfit";
import { loadDraft } from "../lib/generateDraft";
import { promptTerms } from "../lib/prompt/promptOutline";
import { lockable, protectedBy, type Proposal, type Section, type Suggestion } from "./conversationLocks";
import { readBranches, type Branch } from "../lib/brief";
import { readCards, type CompareCard } from "../lib/compare";
import { readRuns, type RunRef } from "../lib/runs";
import { newId } from "../lib/ids";
import type { Attachment } from "../lib/pictures";
import { randomKey, readComparisons, readTrial, validKey, type Comparison, type Trial } from "../lib/trials";

export type Turn = {
  /** Stable for the turn's life (keys, the turn a resend replaces, the
   * proposal a message reopens), whatever comes or goes before it. Given
   * when the turn joins its thread (`withTurnIds`): set on every stored turn. */
  id?: number;
  /** Its place in the conversation, the same on every device (`withTurnIds`). */
  order?: number;
  message: string;
  reply: string;
  diagnostics?: string[];
  usedMemories?: string[];
  /** The checkpoints compared for the answer. Saved as a part of its own
   * (`threadParts`), and only ever as private as the turn. */
  advice?: Advice;
  ignoredMemories?: string[];
  private?: boolean;
  /** A private turn written on another device: only its place is known here. */
  elsewhere?: boolean;
  /** Stays on this device though it isn't private: "note", recipe edits
   * logged with a private turn; "recipe", the first turn after the recipe
   * was edited while Private turn was on, and so does what goes on from it
   * (`trials.sharing`). */
  kept?: "note" | "recipe";
  reference?: string;
  /** The image the user added to the message by hand. A library one is its
   * `reference` too, but on a private turn. */
  attachments?: Attachment[];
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
  /** The output whose recipe a note says was taken (id). */
  took?: string;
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
  batch?: {
    id: number; created: number; recipe: GenerateForm;
    /** Its outputs' ids, in order, once it's settled and they're numbered:
     * what the conversation needs of it without loading it again. */
    outputs?: string[];
    /** The branch it was queued on, and the image that branch builds from
     * (id): where its outputs came from. */
    branch?: number;
    source?: string;
    /** Queued with anything a private turn wrote: nothing about it, or what
     * is continued from it, is kept on the server. */
    private?: boolean;
    /** Queued on a branch with a baseline: the trial as the server
     * snapshotted it (both recipes and their diff), kept here so it holds
     * with trial history off. */
    trial?: Trial;
  };
  /** The batch's image the user picked for the model to check; viewing one
   * picks nothing. */
  picked?: string;
  /** The open proposal this turn's message settled (refined or dismissed),
   * and its turn, as they were before: taking the message back reopens it. */
  reopens?: { turn: Turn; pending: Pending };
  /** Its proposal, still open, while another turn's is the one shown
   * (`Thread.pending`): two devices can each have asked. */
  open?: Pending;
};
/** `turn`, the one whose proposal it is (id). */
export type Pending = { options: Proposal[]; base: GenerateForm; option: number; skipped: number[]; turn?: number };
/** What a conversation is worked on with: it goes from device to device as
 * one, and never under the user's hands (`Thread.elsewhere`). */
export type Desk = Pick<Thread, "draft" | "seen" | "locks" | "active" | "selections" | "branch" | "privateRecipe">;
export type Thread = {
  id: number;
  name: string;
  draft: GenerateForm;
  text: string;
  /** The image added to the message being typed. */
  staged?: Attachment[];
  locks: string[];
  turns: Turn[];
  active?: string;
  selections?: Record<number, string>;
  follow?: number;
  /** The recipe as the model last knew it: what the user changes from it is
   * logged as their edits. */
  seen?: GenerateForm;
  pending?: Pending;
  /** Memory options for the composer, including drafts restored by Edit. */
  draftMemory?: {
    private?: boolean; ignoreMemories?: string[];
    /** The recipe (`recipeKey`) when Private turn was turned on. */
    recipe?: string;
  };
  /** The recipe was edited while Private turn was on, and no turn says so
   * yet (`Turn.kept`). */
  privateRecipe?: boolean;
  /** A typed message on its way, saved so that a reload doesn't lose it:
   * found with no answer coming, it was interrupted. */
  sending?: { message: string; private?: boolean; reference?: string; attachments?: Attachment[]; ignoreMemories?: string[];
    /** The turn (id) whose suggestion it was sent over. */
    over?: number };
  /** When its latest turn was added (ms), else when it was started. */
  last?: number;
  /** Each output's number (#N) by image id, given once when its batch is
   * first read: a batch gone, imported late or hidden leaves a gap rather
   * than moving the later ones. */
  numbers?: Record<string, number>;
  /** The highest number given on any device, to outputs not named here too. */
  top?: number;
  /** Where the conversation builds from, each with its working brief
   * (`lib/brief`); none saved, it is on its start with an empty brief. */
  branches?: Branch[];
  /** The branch in use (id). */
  branch?: number;
  /** A random key the server keeps this thread's trials under (when trial
   * history is on): deleting the thread deletes them by it. Never the
   * `id`, which restarts at 1 in a fresh browser. */
  key?: string;
  /** The user's comparisons of two outputs (`lib/trials`), each on the
   * branch it was made on. */
  comparisons?: Comparison[];
  /** Compare cards in the log (`lib/compare`), each after the turn it
   * was opened at. */
  compares?: CompareCard[];
  /** The runs started here (experiments, calibrations): their ids and their
   * places in the log. The server has the rest. */
  runs?: RunRef[];
  /** The name comes from a private turn, or may: it stays on this device. */
  nameLocal?: boolean;
  /** The desk as another device left it since: offered, never put in place.
   * `asked`: this one's was saved over it, so only when the user asks. */
  elsewhere?: Desk & { asked?: boolean };
  /** Only its row is here: the rest is read when it is opened. */
  stub?: boolean;
  /** Deleted on another device: "kept", still here for what only this one
   * has; "empty", nothing is, and it goes once it is not the one shown. */
  gone?: "kept" | "empty";
};
export const NEW_THREAD_NAME = "New conversation";
/** A conversation whose name stays on the device it was given on. */
export const UNNAMED = "Private conversation";
/** The name a list shows for `t`. */
export const threadLabel = (t: Thread) => t.name === NEW_THREAD_NAME && t.turns.some(x => x.elsewhere) ? UNNAMED : t.name;
/** An id no thread has had: a deleted one's id is never given again (the
 * Describe box keeps proposals by thread id). */
let lastThreadId = 0;
export function nextThreadId(threads: Pick<Thread, "id">[]) {
  lastThreadId = Math.max(Date.now(), lastThreadId + 1, ...threads.map(t => t.id + 1));
  return lastThreadId;
}
export function newThread(id: number, draft: GenerateForm): Thread {
  return { id, key: randomKey(), name: NEW_THREAD_NAME, draft, locks: [], turns: [], text: "", last: Date.now() };
}

/** Numbers for the outputs not numbered yet, after the highest so far:
 * `batches`, each batch's output ids in turn order, null for one still
 * loading (numbering waits there, so an earlier batch never comes after a
 * later one); `top`, the highest given elsewhere. Pure. */
export function newNumbers(known: Record<string, number> | undefined, batches: (string[] | null)[], top = 0): Record<string, number> {
  let next = Math.max(top, ...Object.values(known ?? {})) + 1;
  const added: Record<string, number> = {};
  for (const ids of batches) {
    if (!ids) break;
    for (const id of ids) if (known?.[id] == null && added[id] == null) added[id] = next++;
  }
  return added;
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

/** `turns` with an id and a place on each, places going up: a turn put
 * between two gets one between theirs, one at the end the next. Unchanged
 * (the same array) when all are right. Pure but for the ids. */
export function withTurnIds(turns: Turn[]): Turn[] {
  const after = (t: Turn, order: number, id: number) => t.order != null && (t.order > order || (t.order === order && t.id! > id));
  if (turns.every((t, i) => t.id != null && (i ? after(t, turns[i - 1].order!, turns[i - 1].id!) : t.order != null))) return turns;
  const used = turns.map(t => t.id ?? 0);
  let order = 0, id = -1;
  return turns.map((t, i) => {
    const mine = t.id ?? newId(used);
    if (t.id == null) used.push(mine);
    let place = t.order;
    if (place == null || !after({ ...t, id: mine }, order, id)) {
      const next = turns.slice(i + 1).find(x => x.order != null && x.order > order)?.order;
      place = next != null ? (order + next) / 2 : Math.floor(order) + 1;
    }
    order = place;
    id = mine;
    return t.id === mine && t.order === place ? t : { ...t, id: mine, order: place };
  });
}

/** Where turn `id` is in `turns`; -1 when it's gone. */
export const turnAt = (turns: Turn[], id: number | undefined) => id == null ? -1 : turns.findIndex(t => t.id === id);
/** A saved thread as far as it reads: a brief, branch, comparison or trial
 * that doesn't is dropped, never the thread. */
export function readThread(t: Thread): Thread {
  // Only tags and the sections a proposal can change take a lock.
  const held = (key: string) => key.startsWith("tag:") || lockable.includes(key as Section);
  const branches = readBranches(t.branches, restore);
  const turns = withTurnIds(t.turns).map(readTurnTrial);
  return {
    ...t, turns, locks: t.locks.filter(held), draft: restore(t.draft), branches,
    branch: branches?.some(b => b.id === t.branch) ? t.branch : undefined,
    key: validKey(t.key) ?? randomKey(), comparisons: readComparisons(t.comparisons), compares: readCards(t.compares), runs: readRuns(t.runs),
    ...(t.pending ? { pending: { ...t.pending, turn: t.pending.turn ?? turns[turns.length - 1]?.id } } : {}),
  };
}
/** `turn` with its batch's saved trial as far as it reads. */
export function readTurnTrial(turn: Turn): Turn {
  if (!turn.batch || turn.batch.trial === undefined) return turn;
  const trial = readTrial(turn.batch.trial);
  const batch = { ...turn.batch };
  delete batch.trial;
  return { ...turn, batch: trial ? { ...batch, trial } : batch };
}

/** What the model looked up, without what came back (it can be long, and
 * is only for show). */
export const quiet = (calls: ToolCall[]) => calls.map(c => ({ did: c.did, got: "" }));

/** The browser's store, or null where even reaching it throws (storage
 * blocked for the site). */
export function browserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** The edit route's answers as proposals: prompt and negative changes, and
 * the cast's (a swap, a removal or an addition). */
export type EditVariant = {
  changes: Change[]; negative?: Change[]; characters: string[];
  diagnostics?: string[];
  reason?: string; reply?: string; images?: string[]; calls?: ToolCall[]; dropped?: string[];
};
export function toProposals(variants: EditVariant[], characters: string[]): Proposal[] {
  return variants.map(v => ({
    diagnostics: v.diagnostics,
    reply: v.reply || v.reason || "", title: "", dropped: v.dropped ?? [], images: v.images ?? [], calls: v.calls ?? [],
    changes: [
      ...v.changes.map(c => ({ ...c, field: "Prompt" as const })),
      ...(v.negative ?? []).map(c => ({ ...c, field: "Negative" as const })),
      ...castChanges(characters, v.characters).map(c => ({ ...c, field: "Characters" as const })),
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
    ...turn, reply: proposal.reply, diagnostics: proposal.diagnostics,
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

/** The newest batch's turn while it can still be reviewed: nothing was said
 * since. Continuing from one of its own outputs (or taking its recipe) only
 * leaves a note after it, so its review still comes. Pure. */
export function reviewableTurn(turns: Turn[], outputs: (turn: Turn) => readonly string[]): Turn | undefined {
  let i = turns.length - 1;
  while (i >= 0 && !turns[i].batch && !turns[i].message && (turns[i].edits || turns[i].took)) i--;
  const turn = turns[i];
  if (!turn?.batch || turn.reviewed) return undefined;
  const own = outputs(turn);
  return turns.slice(i + 1).every(t => !t.took || own.includes(t.took)) ? turn : undefined;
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

const terms = (text: string) => promptTerms(text).filter(t => t.kind !== "noise").map(t => t.weight && t.weight !== 1 ? `${t.name}:${t.weight}` : t.name);

function listEdit(label: string, before: string[], after: string[]): string | null {
  const added = after.filter(x => !before.includes(x));
  const removed = before.filter(x => !after.includes(x));
  if (!added.length && !removed.length) return null;
  return `${label} ${[...added.map(x => "+" + x), ...removed.map(x => "−" + x)].join(", ")}`;
}

const was = (label: string, a: unknown, b: unknown, show = (v: unknown) => String(v ?? "default")) =>
  a === b ? null : `${label} ${show(a)} → ${show(b)}`;

/** The words of the layers besides Prefix, Character, Prompt and Style:
 * free text, presets (their text when picked), embeddings. */
const otherLayers = (f: GenerateForm) => f.blocks.flatMap(b =>
  b.kind === "text" ? terms(b.text) : b.kind === "preset" ? terms(b.preset?.text ?? "")
    : b.kind === "embedding" && b.name ? ["embedding:" + b.name] : []);

/** Each style LoRA kept on both sides whose strength or switch changed. */
function loraEdits(before: GenerateForm, after: GenerateForm) {
  return after.loras.flatMap(l => {
    const b = before.loras.find(x => x.name === l.name);
    if (!b) return [];
    return [
      was(`LoRA ${l.name} strength`, b.strength, l.strength),
      !b.off !== !l.off ? `LoRA ${l.name} ${l.off ? "off" : "on"}` : null,
    ];
  });
}

/** What changed for each character picked on both sides: outfit, the
 * identity tags struck, their LoRA switched off. One just picked is left
 * out: the page fills those in, and the Characters line says it came. */
function characterEdits(before: GenerateForm, after: GenerateForm) {
  return after.characters.filter(c => before.characters.includes(c) && !before.fresh.includes(c) && !after.fresh.includes(c))
    .flatMap(c => {
      const old = before.outfits[c];
      const now = after.outfits[c];
      const outfit = (old?.id ?? null) !== (now?.id ?? null)
        ? `${c} outfit ${old?.name ?? "none"} → ${now?.name ?? "none"}`
        : listEdit(`${c} outfit`, wornTags(old), wornTags(now));
      // Struck is "−", given back "+".
      const identity = listEdit(`${c} identity tags`, after.identityOff[c] ?? [], before.identityOff[c] ?? []);
      const lora = before.loraOff.includes(c) !== after.loraOff.includes(c)
        ? `${c} LoRA ${after.loraOff.includes(c) ? "off" : "on"}` : null;
      return [outfit, identity, lora];
    });
}

/** What changed in the recipe from `before` to `after`, one line per part
 * (prompt, prefix, other layers and negative by tag, characters and what
 * each wears, LoRAs with strength and switch, checkpoint, size, sampling,
 * seed, workflow). Batch size, count and name are left out: the model has
 * no use for them. Pure. */
export function recipeEdits(before: GenerateForm, after: GenerateForm): string[] {
  const seed = (f: GenerateForm) => f.seed.mode === "fixed" && f.seed.value != null ? String(f.seed.value) : "random";
  const negative = (f: GenerateForm) => terms([f.negativePreset?.text, f.negative].filter(Boolean).join(", "));
  const sampling = (Object.keys({ ...before.sampling, ...after.sampling }) as (keyof GenerateForm["sampling"])[])
    .map(k => was(k[0].toUpperCase() + k.slice(1), before.sampling[k], after.sampling[k]));
  return [
    listEdit("Prompt", terms(before.prompt), terms(after.prompt)),
    listEdit("Prefix", terms(before.prefix?.text ?? ""), terms(after.prefix?.text ?? "")),
    listEdit("Other layers", otherLayers(before), otherLayers(after)),
    listEdit("Negative", negative(before), negative(after)),
    listEdit("Characters", before.characters, after.characters),
    ...characterEdits(before, after),
    listEdit("LoRAs", before.loras.map(l => l.name), after.loras.map(l => l.name)),
    ...loraEdits(before, after),
    // From unset, a default the page filled in, not the user's pick.
    before.workflow ? was("Workflow", before.workflow, after.workflow) : null,
    before.checkpoint ? was("Checkpoint", before.checkpoint, after.checkpoint) : null,
    was("Size", `${before.width}×${before.height}`, `${after.width}×${after.height}`),
    ...sampling,
    was("Seed", seed(before), seed(after)),
  ].filter((x): x is string => !!x);
}
