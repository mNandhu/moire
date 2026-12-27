import type { Advice } from "@/features/llm/lib/advice";
import type { ToolCall } from "@/features/llm/lib/llmApi";
import { castChanges, type Change } from "@/features/llm/lib/promptChanges";
import type { GenerateForm } from "./generateForm";
import { lockable, protectedBy, type Proposal, type Section, type Suggestion } from "./conversationLocks";
import { readBranches, type Branch } from "./brief";
import { readCards, type CompareCard } from "./compare";
import { readRuns, type RunRef } from "./runs";
import { restore } from "./generateDraft";
import { newId } from "./ids";
import type { Attachment } from "./pictures";
import { randomKey, readComparisons, readTrial, validKey, type Comparison, type Trial } from "./trials";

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
