import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { readAdvice, type Advice } from "@/features/llm/lib/advice";
import { NOTHING_LEFT } from "@/features/generate/lib/describe";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { feedbackOf, useEditPrompt, useWritePrompt, withCall, type Feedback, type LiveCall } from "@/features/llm/lib/llmApi";
import type { GenerateForm } from "../lib/generateForm";
import type { BoardLayer } from "../lib/promptBoard";
import { closedBy, editProposals, editRequest, openSuggestion } from "../lib/openSuggestion";
import { writtenProposal, type Proposal } from "../lib/conversationLocks";
import { conversationContext, inHistory } from "../lib/conversationContext";
import { NEW_THREAD_NAME, threadName, type Thread, type Turn } from "../lib/conversationState";
import { before, openAt, pendingTurn, reopening, settledBy, withoutReopens, withPending } from "../lib/conversationTurns";
import { activeBranch, briefPayload, foldUpdate, prunedBriefs, withBranch, type BriefUpdate } from "../lib/brief";
import { newId } from "../lib/ids";
import { sentAttachments, type Attachment } from "../lib/pictures";
import { baselinePrompt, baselineRest, comparisonsPayload, privateOutput, runOf } from "../lib/trials";
import type { ThreadPatch } from "./useThreads";
import type { Shot } from "./useConversationRuns";

/** The image a turn is about, with its check. */
type About = { shot: Shot; feedback?: Feedback };

export type AskOptions = {
  message: string;
  /** The app's own message says a private judgment: sent as usual, then
   * kept as a private turn, so later requests leave it out. */
  privateJudgment?: boolean;
  private?: boolean;
  ignoreMemories?: string[];
  /** Explicit attachment saved with an interrupted or retried turn. */
  reference?: string;
  /** The images added by hand to a message sent again; a typed one's are the
   * thread's (`Thread.staged`). */
  attachments?: Attachment[];
  /** The model's own turn on new Insights: no message shown. */
  auto?: boolean;
  about?: About;
  /** The turn (id) this one stands in for (a retry of the latest): it is
   * replaced, and hidden meanwhile. */
  replaces?: number;
  /** Sent from the message box: cleared at once, given back on failure
   * or Stop, and saved with the thread while on its way. Default: not
   * `auto`. */
  typed?: boolean;
  /** An interrupted message sent again: saved while on its way as a typed
   * one is, the box left alone, and kept on failure. */
  resent?: boolean;
  /** `resent`: the turn (id) whose suggestion it was first sent over, used
   * while that one is still open; never another. */
  over?: number;
  /** The batch (id) this turn reviews: marked reviewed with the answer. */
  reviews?: number;
};

/** How the conversation names output `id` ("#4"), from its numbers. */
export function imageLabel(t: Pick<Thread, "numbers">, id: string) {
  const n = t.numbers?.[id];
  return n != null ? "#" + n : undefined;
}

/** The output a label names ("#4"), from the thread's numbers. */
function labelled(t: Pick<Thread, "numbers">, label?: string) {
  const n = label && /^#(\d+)$/.exec(label)?.[1];
  if (!n) return undefined;
  return Object.entries(t.numbers ?? {}).find(([, x]) => x === Number(n))?.[0];
}

/** `t` as it was before turn `replaces`, asked again: its briefs without what
 * that turn added, which the new answer says again. */
const asAsked = (t: Thread, replaces?: number): Thread =>
  replaces == null ? t : prunedBriefs({ ...t, turns: t.turns.filter(x => x.id !== replaces) });

/** The longest a turn is waited for. One turn can be several model calls
 * (lookups, drafts), each bounded on the server; this bounds the lot. */
export const TURN_DEADLINE = 5 * 60_000;

/** A turn on its way, shown in place of the answer to come. */
export type Asking = { message: string; attachments?: Attachment[]; private?: boolean; thread: number; replaces?: number; calls?: LiveCall[] };

/** One model turn at a time for the thread shown. `ask` resolves whether
 * an answer came, or null when another turn was already on its way. */
export function useConversationAsk({ model, thread, form, board, variants, include, reference, viewed, edits, shots, updateThread, setError }: {
  model: { vision: boolean } | null;
  thread: Thread;
  form: GenerateForm;
  board: BoardLayer[];
  variants: number;
  /** The image to attach when the turn is about none (`reference`), and
   * whether to. */
  include: boolean;
  reference?: string;
  /** The image viewed and its current check: what a turn is about unless
   * told otherwise. */
  viewed: { shot?: Shot; feedback?: Feedback };
  /** The user's recipe edits since the model's last turn, logged as one turn. */
  edits: Turn[];
  shots: Shot[];
  updateThread: (id: number, patch: ThreadPatch) => void;
  setError: (error: string) => void;
}) {
  const write = useWritePrompt();
  const edit = useEditPrompt();
  const qc = useQueryClient();
  const [asking, setAsking] = useState<Asking | null>(null);
  // Taken at once, before any wait: a second click, or the review coming
  // due, finds it taken.
  const held = useRef(false);
  // Aborts the turn on its way: Stop, the deadline, or leaving the page.
  const abort = useRef<AbortController>(undefined);
  useEffect(() => () => abort.current?.abort("gone"), []);

  /** The images added by hand to the message `o` sends. */
  const added = ({ auto = false, typed = !auto, ...o }: AskOptions) => auto ? undefined : typed && o.replaces == null && !o.resent ? thread.staged : o.attachments;

  function claim(o: AskOptions) {
    if (held.current || !model) return false;
    held.current = true;
    setAsking({ message: o.auto ? "" : o.message, attachments: added(o), private: o.private, thread: thread.id, replaces: o.replaces });
    return true;
  }

  async function answer(o: AskOptions, readAbout?: () => Promise<About | undefined>): Promise<boolean> {
    const { message, auto = false, replaces, typed = !auto, resent = false, reviews } = o;
    const id = thread.id;
    // The locks as sent, as the model read them, settle the open proposal.
    const { locks } = thread;
    // The branch asked on: its brief is sent, and what the answer adds to
    // it goes there, wherever the user is by then.
    const branch = activeBranch(asAsked(thread, replaces));
    // The turn whose proposal this is sent over: another may be open by the
    // time it is answered, opened on another device.
    // Asked again, the message is over what it was sent over then.
    const then = replaces != null ? { ...thread, ...before(thread, replaces) } : { ...thread, over: resent ? o.over : pendingTurn(thread)?.id };
    const waiting = openAt(then, then.over)?.pending;
    const over = waiting && then.over;
    const liveRun = (id: string) => shots.find(s => s.image._id === id)?.run;
    const isPrivate = (image: string) => privateOutput(thread.turns, image, liveRun);
    const control = new AbortController();
    abort.current = control;
    const deadline = window.setTimeout(() => control.abort("late"), TURN_DEADLINE);
    setError("");
    // The images the user attached: saved with the message, for Retry. A
    // review's image is the conversation's own output (`about`), not this.
    const attachments = added(o);
    const attached = o.private || auto ? undefined
      : attachments ? undefined
      : replaces != null || resent || !typed ? o.reference : include ? reference : undefined;
    if (typed || resent) updateThread(id, {
      ...(typed ? { text: "", staged: undefined, draftMemory: undefined } : {}),
      sending: { message, private: o.private || undefined, reference: attached, attachments,
        ignoreMemories: o.ignoreMemories?.length ? o.ignoreMemories : undefined, over },
    });
    try {
      if (attachments && !model?.vision) throw new Error("This model can’t see images. Pick another, or remove them.");
      const sent = attachments && await sentAttachments(attachments, thread.key!, !!o.private);
      const about = o.about ?? await readAbout?.();
      // The image asked about: the one picked for review, else the one viewed.
      const fb = about ? about.feedback : viewed.feedback;
      const image = !o.private && about ? about.shot.image._id : attached;
      const base = settledBy({ ...then, turns: "at" in then ? then.turns.slice(0, then.at) : then.turns }, over);
      // The app's own comment on a private output's verdict says that verdict.
      const history = base.filter(t => !(t.auto && t.about && isPrivate(t.about)));
      const common = {
        text: message, characters: form.characters, checkpoint: form.checkpoint, workflow: form.workflow,
        variants, reference_id: model?.vision && !sent ? image : undefined, attachments: sent, chat: true,
        private: o.private, ignore_memories: o.ignoreMemories,
        // Without it no other conversation's trials are read: not for a
        // private output's verdict, whose turn is private.
        thread: o.privateJudgment ? undefined : thread.key,
        conversation: conversationContext({ ...thread, turns: [...history, ...edits] }, form, o.private ? undefined : fb,
          o.private ? undefined : (about?.shot ?? viewed.shot)?.run.recipe.prompt),
        brief: briefPayload(branch.brief, branch.baseline, image => imageLabel(thread, image), {
          ...comparisonsPayload(thread.comparisons, branch.id, image => imageLabel(thread, image), isPrivate),
          isPrivate,
          baselinePrompt: baselinePrompt(thread.turns, branch.baseline, liveRun),
          baselineRest: baselineRest(thread.turns, branch.baseline, liveRun),
        }),
        // The app's own message says nothing of what the user wants.
        capture: !auto && !o.private,
        signal: control.signal,
        // Each lookup shown as it happens, in the reply's place.
        onCall: (call: LiveCall) => setAsking(a => a && { ...a, calls: withCall(a.calls ?? [], call) }),
      };
      // Also of a turn the history leaves out for its image: only the changes
      // go, which Apply would put in the prompt, never its words. Never of a
      // private one or one that used memories, nor for the app's own message.
      const open = waiting && !auto && history.some(t => t.id === over && inHistory({ ...t, reference: undefined }))
        ? openSuggestion(waiting, form, locks) : undefined;
      let options: Proposal[];
      // What the user's message adds to the brief: one answer's (the first
      // that says), for the turn, whichever option is picked.
      let noted: BriefUpdate | undefined;
      let usedMemories: string[] | undefined;
      let advice: Advice | undefined;
      let closed: ReturnType<typeof closedBy>;
      if (form.prompt.trim() || form.characters.length || open?.on.length) {
        const result = await edit.mutateAsync({
          ...common, ...editRequest(form, board, open), locks,
        });
        usedMemories = result.used_memories;
        advice = readAdvice(result.advice);
        noted = result.variants.find(v => v.brief)?.brief;
        options = editProposals(result.variants, form, open);
        closed = closedBy(result.variants);
      } else {
        const result = await write.mutateAsync({ ...common, open_suggestion: !!open });
        usedMemories = result.used_memories;
        advice = readAdvice(result.advice);
        noted = result.variants.find(v => v.brief)?.brief;
        options = result.variants.map(writtenProposal);
      }
      if (!options.length) throw new Error("No answer came back. Try rephrasing your request.");
      // A question answered with nothing to change is just a reply.
      const proposes = options.some(p => p.changes.length);
      const said = options[0];
      updateThread(id, t => {
        const now = replaces != null ? { ...t, ...before(t, replaces) } : t;
        // A plain reply leaves the open proposal as it is. Refined, or
        // dropped for something else, it is settled, whatever is proposed.
        const settles = proposes || !!closed;
        const kept = withoutReopens(settles ? settledBy(now, over, closed !== "restarted", locks) : now.turns, settles ? undefined : pendingTurn(now)?.id);
        const earlier = reviews == null ? kept : kept.map(turn => turn.batch?.id === reviews ? { ...turn, reviewed: true } : turn);
        // Kept so that taking this message back opens the proposal again.
        const reopens = settles ? reopening(now, over) : undefined;
        // Ids given here, so the brief can name the turn that added to it.
        const used = t.turns.map(x => x.id ?? 0);
        const give = () => { const id = newId(used); used.push(id); return id; };
        const logged = edits.map(e => ({ ...e, id: give() }));
        const turnId = give();
        // The app's own message on new Insights says nothing of the user's.
        const seen = (about?.shot ?? viewed.shot)?.image._id;
        const briefed = !auto && noted && t.branches?.some(b => b.id === branch.id) !== false
          ? withBranch(asAsked(t, replaces), branch.id, b => {
            const image = (label?: string) => label ? labelled(t, label) : seen;
            const run = (id: string) => runOf(t.turns, id, liveRun);
            // Undo, too, then takes back only the user's own edit.
            return { ...b, brief: foldUpdate(b.brief, noted, turnId, image, run), undo: b.undo && foldUpdate(b.undo, noted, turnId, image, run) };
          })
          : {};
        return {
          ...briefed,
          name: !auto && t.name === NEW_THREAD_NAME ? threadName(message, options) : t.name,
          follow: undefined, seen: form,
          ...(typed || resent ? { sending: undefined } : {}),
          ...withPending(now, [...earlier, ...logged, {
            id: turnId, message, ...(auto ? { auto: true, ...(about ? { about: about.shot.image._id } : {}) } : {}),
            ...(reopens ? { reopens } : {}),
            usedMemories, ignoredMemories: o.ignoreMemories, ...(advice ? { advice } : {}),
            private: o.private || o.privateJudgment || undefined, reference: attached, ...(attachments ? { attachments } : {}),
            diagnostics: proposes ? undefined : said.diagnostics,
            reply: proposes ? "" : said.reply || (closed ? NOTHING_LEFT : "I have nothing to change for that."),
            ...(!proposes && said.images.length ? { images: said.images } : {}),
            ...(!proposes && said.calls.length ? { calls: said.calls } : {}),
          }], proposes ? { options, base: form, option: 0, skipped: [], turn: turnId } : undefined, settles ? [over] : []),
        };
      });
      return true;
    } catch (e) {
      const why = control.signal.aborted ? control.signal.reason : null;
      // Gone with the page: saved as on its way, it shows as interrupted.
      if (why === "gone") return false;
      // A page going away fails its requests just before it is saved: past
      // this wait only one that stays gives the message back.
      if (!why) await new Promise(done => window.setTimeout(done));
      if (why === "late") setError(`No answer after ${TURN_DEADLINE / 60_000} minutes. Try again.`);
      else if (why !== "stop") setError(llmErrorText(e));
      // The message goes back to the box, to send again.
      if (typed) updateThread(id, { text: message, staged: attachments, sending: undefined,
        draftMemory: { private: o.private, ignoreMemories: o.ignoreMemories },
      });
      return false;
    } finally {
      window.clearTimeout(deadline);
      if (abort.current === control) abort.current = undefined;
      held.current = false;
      setAsking(null);
    }
  }

  async function ask(o: AskOptions): Promise<boolean | null> {
    return claim(o) ? answer(o) : null;
  }

  /** Ask a turn's message again: the latest one is replaced, an older one
   * asked again at the end. A review is asked about the same image, with
   * its check as it is now. */
  function retry(turn: Turn, ignoreMemories?: string[]) {
    const latest = thread.turns[thread.turns.length - 1] === turn || pendingTurn(thread) === turn;
    const o = { message: turn.message, private: turn.private, reference: turn.reference, attachments: turn.attachments, ignoreMemories: [...new Set([...(turn.ignoredMemories ?? []), ...(ignoreMemories ?? [])])], auto: !!turn.auto, typed: false, replaces: latest ? turn.id : undefined };
    if (!claim(o)) return;
    const shot = turn.about ? shots.find(s => s.image._id === turn.about) : undefined;
    void answer(o, async () => shot && {
      shot, feedback: (await feedbackOf(qc, shot.image._id).catch(() => null)) ?? undefined,
    });
  }

  /** Stops the turn on its way; a typed message goes back to the box. */
  const stop = () => abort.current?.abort("stop");

  return { ask, retry, stop, asking };
}
