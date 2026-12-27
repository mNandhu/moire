import { switchWorkflow } from "../lib/composerEdits";
import { SavedMemory } from "./ConversationMemory";
import { useChatMemorySave, useMemory, previewTurnMemory } from "@/features/llm/lib/memoryApi";
import { useContext, useEffect, useRef, useState } from "react";
import { ArrowDown, ImagePlus, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { InlineRename } from "@/components/ui/InlineRename";
import { Tooltip } from "@/components/ui/Tooltip";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { AssistantContext } from "@/features/llm/components/AssistantProvider";
import { useFeedback, useLlmSettings, useLlmStatus } from "@/features/llm/lib/llmApi";
import { modelState } from "@/features/llm/lib/llmState";
import { type Batch, invalidateQueue, moreSeeds, type QueueBody, useGenerators } from "../lib/generate";
import { type GenerateForm } from "../lib/generateForm";
import type { BoardLayer } from "../lib/promptBoard";
import type { ThreadPatch, useThreads } from "../hooks/useThreads";
import { useStickToBottom } from "../hooks/useStickToBottom";
import { keepTexts, runLocks, sameRecipe, withPicked, type Run } from "../lib/runs";
import { errorText, isNotFound } from "@/lib/api";
import { CalibrationHost } from "./Calibration";
import { RunCard, type Picked } from "./RunCard";
import { ContinueButton } from "./RunViewer";
import { ExperimentStart, type Match } from "./ExperimentStart";
import { useConversationRuns, type Shot } from "../hooks/useConversationRuns";
import { useConversationAsk } from "../hooks/useConversationAsk";
import { useAutoReview } from "../hooks/useAutoReview";
import { switchCheckpoint } from "../lib/baseModels";
import { useModelBook } from "../hooks/useModelBook";
import { CheckpointCompare } from "./CheckpointCompare";
import { ckptKey } from "@/features/metadata/lib/modelNames";
import { runBarOf } from "../lib/generatorRunBar";
import { ConversationRecipe, type RecipeProps } from "./ConversationRecipe";
import { useOutputUrl, VerdictControl } from "./ConversationOutput";
import { ConversationTimeline, TIMELINE_PAGE } from "./ConversationTimeline";
import { ConversationProposal } from "./ConversationProposal";
import { PhoneConversationHeader } from "./PhoneConversationHeader";
import { ConversationListButton, ConversationThreads, LIST_HIDES, ROW } from "./ConversationThreads";
import { ConversationComposer } from "./ConversationComposer";
import { useAddImage } from "../hooks/useAddImage";
import { attachmentBlock, leftOf, pictureOf, readPicture, sameAttachment, sentAttachments } from "../lib/pictures";
import { applyProposal, fitting } from "../lib/conversationLocks";
import { finishTurn, newThread, nextThreadId, selectedChanges, threadLabel, type Turn } from "../lib/conversationState";
import { recipeEdits } from "../lib/recipeEdits";
import { restore } from "../lib/generateDraft";
import { inBox, pendingTurn, takeBack } from "../lib/conversationTurns";
import { ConversationBrief } from "./ConversationBrief";
import { appliedChanges, madePrivately, privateOutput } from "../lib/trials";
import { recordTrial } from "../lib/trialsApi";
import { useComparisons } from "../hooks/useComparisons";
import { useCompareCards } from "../hooks/useCompareCards";
import { logged, selection, useRecipeTaking } from "../hooks/useRecipeTaking";
import { useShownRun } from "../hooks/useShownRun";
import { useThreadSwitch } from "../hooks/useThreadSwitch";
import { MoreSeedsButton } from "./MoreSeeds";
import { ComparePick } from "./ComparePick";
import { activeBranch, branchesOf, clearVerdict, editBrief, setVerdict, undoBrief, verdictOn, type Brief } from "../lib/brief";
import { imageLabel } from "../hooks/useConversationAsk";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useNarrowPage } from "@/hooks/useNarrowPage";

export type ConversationProps = RecipeProps & {
  visible: boolean;
  /** Whether the draft the page brings came of a private turn. */
  draftPrivate?: boolean;
  /** Told whether the draft came of a private turn, while this shows. */
  tellPrivate?: (secret: boolean) => void;
  openNav?: (() => void) | null;
  phoneTools?: React.ReactNode;
  /** Manual or Conversation, where the page header has it. */
  phoneModes?: React.ReactNode;
  phoneStatus?: React.ReactNode;
  board: BoardLayer[];
  blocked: string | null;
  queuePending: boolean;
  enqueue: (secret: boolean) => Promise<Batch>;
  /** A draft as it would be queued. */
  queueBody: (form: GenerateForm) => QueueBody;
  switchDraft: (draft: GenerateForm) => void;
  /** A remix to start a new conversation with, and what to call once it has. */
  remix?: { form: GenerateForm; private: boolean };
  remixStarted?: () => void;
};

/** A finger's height on a phone or any touch screen. */
const TAP = "max-md:h-10 [@media(pointer:coarse)]:h-10";

/** Conversation as it shows, over the threads its host (`Conversation`) keeps.
 * Hidden it draws nothing, but an answer on its way still lands. */
export default function ConversationView({ kept, visible, draftPrivate = false, tellPrivate, board, blocked, queuePending, enqueue, queueBody, switchDraft, remix, remixStarted, openNav, phoneTools, phoneModes, phoneStatus, ...recipe }: ConversationProps & { kept: ReturnType<typeof useThreads> }) {
  const { form, setForm } = recipe;
  const [showRecipe, setShowRecipe] = useState(true);
  const [folded, setFolded] = useLocalPref("moire.generate.threadsFolded", false);
  // One pane at a time: a phone, or a tablet beside the sidebar.
  const phone = useNarrowPage();
  const [phoneView, setPhoneView] = useState<"chat" | "recipe">("chat");
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const phoneRecipe = phone && phoneView === "recipe";
  const { threads, thread, updateThread, switchThread, removeThread, storage, session } = kept;
  const { locks, turns, pending } = thread;
  const update = (patch: ThreadPatch) => updateThread(thread.id, patch);
  const [error, setError] = useState("");
  const [variants, setVariants] = useState(1);
  const ignoreMemories = thread.draftMemory?.ignoreMemories ?? [];
  const privateTurn = !!thread.draftMemory?.private;
  const setPrivateTurn = (value: boolean) => update(t => ({ draftMemory: { ...t.draftMemory, private: value } }));
  const setIgnoreMemories = (ids: string[]) => update(t => ({ draftMemory: { ...t.draftMemory, ignoreMemories: ids } }));
  const [savedMemory, setSavedMemory] = useState<{ id: string; thread: number; created: boolean }>();
  const saveMemory = useChatMemorySave();
  const [attach, setAttach] = useState<{ id: string; checked: boolean }>();
  const assistant = useContext(AssistantContext);
  const statusQuery = useLlmStatus();
  const status = statusQuery.data;
  const { data: llmSettings } = useLlmSettings();
  const { kind } = modelState(statusQuery);
  const model = kind !== "unknown" && status?.configured && status.ok ? { vision: status.vision, model: status.model } : null;
  // What asks it anything waits while another model is being checked: the
  // answer there is is about the one before.
  const ready = kind === "ready" ? model : null;
  const qc = useQueryClient();
  const { data: generators } = useGenerators();
  // The latest turns are shown; older ones on asking, a page at a time.
  const [shownFrom, setShownFrom] = useState({ thread: thread.id, from: Math.max(0, thread.turns.length - TIMELINE_PAGE) });
  const from = shownFrom.thread === thread.id ? shownFrom.from : Math.max(0, thread.turns.length - TIMELINE_PAGE);
  if (shownFrom.thread !== thread.id) setShownFrom({ thread: thread.id, from });
  const showFrom = (at: number) => setShownFrom({ thread: thread.id, from: at });
  const log = useConversationRuns(thread, visible, updateThread, from);
  const { runs, batches, groups, shots, seeds, numbers, number, numbered, load, recovering, auto, unavailable } = log;
  const comparing = useComparisons(thread, updateThread, privateTurn);
  // A jump to an output whose batch is loading for it.
  const [jumping, setJumping] = useState<{ thread: number; n: number; message: string }>();
  const liveRun = (image: string) => shots.find(s => s.image._id === image)?.run;
  const active = shots.find(s => s.image._id === thread.active);
  const activeId = active?.image._id;
  const original = useOutputUrl(activeId);
  const reference = activeId ?? form.remix?.image ?? assistant?.reference;
  // The user's own tick for this image, else Settings' "attach the latest
  // output"; a private turn never carries one.
  const include = !privateTurn && (attach && attach.id === reference ? attach.checked : !!llmSettings?.attach_latest);
  const feedback = useFeedback(activeId ?? "", !!activeId && !!ready?.vision, true);
  const input = useRef<HTMLTextAreaElement>(null);
  const toggle = (key: string) => update(t => ({ locks: t.locks.includes(key) ? t.locks.filter(k => k !== key) : [...t.locks, key] }));

  /** What the user changed since the model's last turn, grouped. */
  const edits = thread.seen ? recipeEdits(restore(thread.seen), form) : [];
  const editsTurn: Turn[] = edits.length ? [{ message: "", reply: "", edits }] : [];

  const { ask, retry, stop, asking } = useConversationAsk({
    model: ready, thread, form, board, variants, include, reference, edits: editsTurn, shots, updateThread, setError,
    viewed: { shot: active, feedback: feedback.data?.outdated ? undefined : feedback.data ?? undefined },
  });
  // A library image being read into the recipe: claimed at once, like a turn.
  const [taking, setTaking] = useState(false);
  const [seeding, setSeeding] = useState(false);
  // A conversation only listed so far, on its way to be opened.
  const [opening, setOpening] = useState(false);
  const adding = useAddImage({ thread, updateThread, setError, off: !!asking || queuePending || taking || opening });
  const sharing = useMemory().data?.settings;
  const staged = thread.staged;
  const block = attachmentBlock(staged, model, sharing);
  const busy = !!asking || queuePending || taking || opening || saveMemory.isPending;
  // What a wait (the library take) finds when it ends.
  const latest = useRef({ id: thread.id, visible, form, edits: editsTurn });
  useEffect(() => { latest.current = { id: thread.id, visible, form, edits: editsTurn }; });
  // Queueable all the same: said on Queue and Generate.
  const noNegative = !form.negativePreset && !form.negative.trim() ? "No negative prompt set" : undefined;
  // The verdict just given: once all are in, the model answers them.
  const [judged, setJudged] = useState<{ run: number; n: number }>();
  const review = useAutoReview({
    turns, runs, groups, batches, vision: !!ready?.vision, number, ask,
    auto: !!llmSettings?.check_generated || !!llmSettings?.attach_latest,
    ready: visible && !!ready && !busy && !pending,
    verdict: shot => verdictOn(activeBranch(thread).brief, shot.image._id), judged,
    pick: shot => update(t => ({ turns: t.turns.map(x => x.batch?.id === shot.run.id ? { ...x, picked: shot.image._id } : x) })),
  });
  const timeline = useStickToBottom<HTMLDivElement>([thread.id, turns.length, visible, phoneRecipe]);

  // By its id: a batch of more seeds may have been queued after it.
  const followed = thread.follow ? runs.find(r => r.id === thread.follow) : undefined;
  const latestImage = followed && shots.find(s => s.run === followed)?.image._id;
  // Queue clears the batch name. Any other change means the user has moved on.
  const unchanged = followed && JSON.stringify({ ...followed.recipe, name: null }) === JSON.stringify({ ...form, name: null });
  useEffect(() => {
    if (thread.follow && latestImage) {
      updateThread(thread.id, t => t.follow !== thread.follow ? {}
        : { active: unchanged && !t.pending ? latestImage : t.active, follow: undefined });
    }
  }, [thread.follow, thread.id, latestImage, unchanged, updateThread]);

  const { switchTo, show, newConversation, nextThread, takeElsewhere, remove } = useThreadSwitch({
    threads, thread, session, switchThread, removeThread, form, switchDraft, visible, busy, setOpening, setError, latest, input,
    left: () => { setAttach(undefined); assistant?.attach(undefined); },
  });
  const select = (shot: Shot) => update(selection(shot));
  // A remix opened here from the image view: a conversation of its own, the
  // one that was open left as it is. Once each (its state can come twice).
  const begun = useRef<GenerateForm>(undefined);
  useEffect(() => {
    if (!remix || begun.current === remix.form) return;
    begun.current = remix.form;
    const target = newThread(nextThreadId(threads), restore(remix.form));
    show(target, false);
    setPhoneView("chat");
    const { image, fixes } = remix.form.remix ?? {};
    const parts = remix.form.seed.mode === "fixed" ? "prompt, settings and seed" : "prompt and settings";
    const tried = fixes?.length ? `, with ${fixes.length} ${fixes.length === 1 ? "fix" : "fixes"}` : "";
    updateThread(target.id, logged({ message: "", recipe: true, ...(image ? { images: [image] } : {}),
      ...(remix.private ? { kept: "recipe" as const } : {}), reply: `Using the ${parts} of this image${tried}` }, target.draft, []));
    remixStarted?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when it comes
  }, [remix]);
  const branch = activeBranch(thread);
  const branches = branchesOf(thread);
  const label = (id: string) => imageLabel(thread, id);
  /** The user's edit of the brief in use. */
  const changeBrief = (fn: (b: Brief) => Brief) => update(t => editBrief(t, fn));
  const { takenForm, takeImage, openBranch, build, backToBaseline, takeLibrary } = useRecipeTaking({
    threads, thread, updateThread, form, setForm, edits: editsTurn, shots, seeds, number, label, busy, setTaking, setError, latest,
  });
  const verdictFor = (shot: Shot) => ({
    current: verdictOn(branch.brief, shot.image._id),
    set: (v: Parameters<typeof setVerdict>[2], facet?: string, note?: string) => {
      changeBrief(b => setVerdict(b, shot.image._id, v, facet, note, shot.run.id, privateTurn));
      setJudged(j => ({ run: shot.run.id, n: (j?.n ?? 0) + 1 }));
    },
    clear: () => changeBrief(b => clearVerdict(b, shot.image._id)),
  });

  const { compareOptions, startCompare, compareCard } = useCompareCards({
    thread, update, comparing, shots, batches, seeds, unavailable, label, from, showFrom,
    restore: busy ? undefined : () => void backToBaseline(),
  });

  function submit() {
    const message = session.shownText().trim();
    if (!ready || busy || adding.pending || block || !message) return;
    if (/^remember this(?=[:\s.!?]|$)/i.test(message)) {
      if (privateTurn) { setError("Turn off Private turn to save a memory."); return; }
      if (!/^remember this:\s*\S/i.test(message)) {
        setError("Use “Remember this: …” and include the preference to save.");
        return;
      }
      setError("");
      const id = thread.id;
      saveMemory.mutate({ message, thread: String(id), private: privateTurn }, {
        onSuccess: item => {
          setSavedMemory({ id: item.id, thread: id, created: item.created });
          updateThread(id, { text: "" });
        },
        onError: error => setError(error.message),
      });
      return;
    }
    const jump = /^(?:go back to|restore|use) (?:image )?#(\d+)$/i.exec(message);
    if (jump) {
      const n = Number(jump[1]);
      const shot = numbered(n);
      if (!shot && !load(n)) { setError("That image isn’t in this conversation."); return; }
      setError("");
      if (shot) takeImage(shot, true, message);
      else setJumping({ thread: thread.id, n, message });
      return;
    }
    void ask({ message, private: privateTurn, ignoreMemories });
  }

  // The jump's batch has loaded: taken as if it had been there.
  const jumpShot = jumping?.thread === thread.id ? numbered(jumping.n) : undefined;
  useEffect(() => {
    if (!jumping || !jumpShot || busy) return;
    setJumping(undefined);
    takeImage(jumpShot, true, jumping.message);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the shot is there
  }, [jumpShot, busy]);

  // --- The server's own runs: experiments and calibrations ----------------
  /** A run just started: in the log after what is there now. `goal`, the
   * message it was started with, which leaves the box. */
  const runStarted = (run: Run, goal?: string) => {
    const owner = thread.id;
    const after = turns[turns.length - 1]?.id;
    updateThread(owner, t => ({
      runs: [...(t.runs ?? []).filter(r => r.id !== run.id), { id: run.id, after, at: run.created_at * 1000 }],
      ...(goal != null && t.text === goal ? { text: "", ...(run.references.length ? { staged: leftOf(t.staged, run.references) } : {}) } : {}),
    }));
    if (latest.current.id === owner) setShownRun(run.id);
  };
  const { shownRun, setShownRun } = useShownRun({
    visible, busy, threads, thread, auto, recovering, from, showFrom, switchTo,
  });
  const where = (key: string | null) => {
    if (key == null) return undefined;
    const t = threads.find(x => x.key === key);
    return !t ? "another conversation" : t.id === thread.id ? "this conversation" : `"${threadLabel(t)}"`;
  };
  const { book, fitting: runnable } = useModelBook(recipe.gen, form.checkpoint);
  const usePicked = (values: Picked, checkpoint: string | null) =>
    setForm(f => withPicked(f, values, runBarOf(recipe.gen).checkpoint ? checkpoint : null));
  /** The image the draft still is the recipe of: the active one, or the
   * one the branch builds from. */
  const builtFrom = () => [active, shots.find(s => s.image._id === branch.baseline)].find(s => s && sameRecipe(takenForm(s, true), form));
  /** Whether a run would start from anything of a private turn: the recipe,
   * or the image it still is the recipe of. One of a run's own images has no
   * turn, and no run is private. */
  function secretStart() {
    if (privateTurn || thread.privateRecipe || appliedChanges(turns, branch.baseline, liveRun).private) return true;
    const from = builtFrom();
    const made = from && turns.find(t => t.batch?.id === from.run.id && t.batch.created === from.run.created);
    return !!made && (!!made.private || !!made.kept || privateOutput(turns, from!.image._id, liveRun));
  }
  const secret = visible && secretStart();
  // A private draft that comes in from outside (Manual's, or a remix) makes
  // the conversation taking it over private. Only as it comes: the page's
  // mark is still the last conversation's just after a switch to another.
  const brought = useRef(false);
  useEffect(() => {
    const came = visible && draftPrivate && !brought.current;
    brought.current = visible && draftPrivate;
    if (!visible) return;
    if (came && !secret) updateThread(thread.id, { privateRecipe: true });
    else tellPrivate?.(secret);
  }, [visible, draftPrivate, secret, thread.id, updateThread, tellPrivate]);
  /** The images an experiment can go towards: those with the message being
   * typed, else the last ones sent. Never a private turn's. */
  function toMatch(): Match | undefined {
    const last = staged ? undefined : turns.filter(t => t.attachments && !t.private && !t.kept).pop();
    // Nothing a private turn made: a run is kept on the server.
    const images = (staged ?? last?.attachments)?.filter(a => !("library" in a) || !madePrivately(threads, { image: a.library }));
    return images?.length && !privateTurn ? { thread: thread.key!, images, goal: last?.message, sent: all => sentAttachments(all, thread.key!, false) } : undefined;
  }
  function experimentPanel(close: () => void, goal: string) {
    const from = builtFrom();
    return <ExperimentStart close={() => { if (latest.current.id === thread.id) close(); }} goal={goal} body={() => queueBody(form)}
      match={toMatch()} checkpoint={runBarOf(recipe.gen).checkpoint && form.checkpoint ? { now: form.checkpoint, all: runnable(recipe.models?.checkpoints ?? []) } : undefined}
      from={from && { id: from.image._id, label: `#${number(from)}`, thumb: from.image.thumb_url ?? undefined }}
      blocked={blocked ?? (secret ? "Not from a private turn or recipe" : pending ? "Settle the suggestion first"
        : locks.includes("Prompt") ? "The prompt is locked" : busy ? "Wait for the answer" : null)}
      weights={recipe.gen?.slots.reads_weights === false ? "This workflow doesn't read weights" : null}
      given={{ thread: thread.key!, private: secret, keep: keepTexts(branch.brief.keep), locks: runLocks(locks), lock_negative: locks.includes("Negative") }}
      where={where} started={run => runStarted(run, goal)} />;
  }
  function runCard({ ref, run, query }: (typeof auto)[number]) {
    const shotOf = (id: string) => shots.find(s => s.image._id === id);
    return (
      <RunCard key={ref.id} id={ref.id} run={run} gone={isNotFound(query?.error)} flash={shownRun === ref.id} label={label}
        nextImage={Math.max(thread.top ?? 0, ...Object.values(numbers)) + 1}
        opened={s => { const shot = shotOf(s.image_id); if (shot) select(shot); }}
        ready={id => !!shotOf(id)}
        takeStep={busy ? undefined : s => { const shot = shotOf(s.image_id); if (shot) takeImage(shot, true, "", true); }}
        continueFrom={busy ? undefined : s => { const shot = shotOf(s.image_id); if (shot) build(shot); }}
        canUseWorkflow={id => !generators || generators.some(g => g._id === id)}
        takePicked={busy ? undefined : (values, checkpoint, id) => {
          const gen = generators?.find(g => g._id === id);
          if (!gen) return;
          setForm(f => withPicked(f.workflow === id ? f : switchWorkflow(f, id, gen, recipe.models?.checkpoints, book), values, runBarOf(gen).checkpoint ? checkpoint : null));
        }}
        close={() => update(t => ({ runs: [...(t.runs ?? []).filter(r => r.id !== ref.id), { ...ref, dismissed: true }] }))}
        more={(s, shut) => {
          const shot = shotOf(s.image_id);
          if (!shot) return null;
          return <>
            <ContinueButton baseline={branch.baseline === s.image_id} run={busy ? undefined : () => { shut(); build(shot); }} />
            <ComparePick tall caption="Compare with another image" number={number(shot)} options={compareOptions(shot)} pick={other => { shut(); startCompare(shot, other); }} />
            {!busy && <MoreSeedsButton tall run={count => { shut(); void queueSeeds(shot, count); }} pending={seeding} />}
            <VerdictControl tall key={s.image_id} number={number(shot)} verdict={verdictFor(shot)} />
          </>;
        }} />
    );
  }
  const openTurn = pendingTurn(thread);
  /** Take the last message back into the box, dropping the model's turn. */
  async function editLast(id: number) {
    const turn = turns.find(t => t.id === id);
    const own = (turn?.attachments ?? []).flatMap(a => pictureOf(a) ?? []);
    if (own.length) {
      // Held here first: with its turn gone, the server lets go of them.
      setError("");
      setTaking(true);
      try {
        const here = await Promise.all(own.map(id => readPicture(thread.key!, id, turn?.private)));
        if (here.some(x => !x)) { setError("The image of this message hasn’t arrived here yet. Try again in a moment."); return; }
      } catch (e) { setError(llmErrorText(e)); return; } finally { setTaking(false); }
      if (latest.current.id !== thread.id || !latest.current.visible) return;
    }
    setAttach(undefined);
    updateThread(thread.id, t => takeBack(t, id));
    input.current?.focus();
  }

  const [settled, setSettled] = useState<number>();
  useEffect(() => {
    if (settled == null) return;
    setSettled(undefined);
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-turn="${settled}"] summary`)?.focus({ preventScroll: true });
  }, [settled]);
  const proposal = pending?.options[pending.option];
  // Only a change the draft no longer fits is held back; the rest apply.
  const fits = proposal && pending ? fitting(proposal, pending.skipped, pending.base, form, locks) : undefined;
  const selected = fits ? selectedChanges(fits.proposal, fits.skipped, locks) : [];
  function finish(apply: boolean) {
    // Held while a turn is on its way: its answer settles the proposal.
    if (busy || !pending || !proposal || (apply && !selected.length)) return;
    // The card goes, its buttons with it: on to the line that stands for it.
    setSettled(openTurn?.id);
    if (apply) setForm(f => applyProposal(f, selected, locks));
    const done = apply && fits ? fits : { proposal, skipped: pending.skipped };
    // The model knows what it changed; the user's own edits stay to log.
    const known = thread.seen ? restore(thread.seen) : pending.base;
    update(t => {
      const of = pendingTurn(t);
      return {
        pending: undefined, seen: apply ? applyProposal(known, selected, locks) : t.seen,
        turns: t.turns.map(x => x !== of ? x : finishTurn(x, done.proposal, apply, done.skipped, locks)),
      };
    });
  }

  async function queue() {
    if (blocked || busy || pending) return;
    setError("");
    try {
      const applied = appliedChanges(thread.turns, branch.baseline, liveRun);
      const secret = privateTurn || !!thread.privateRecipe || applied.private;
      const batch = await enqueue(secret);
      // Where its outputs come from: the branch, and the image it builds from.
      const from = { branch: branch.id, ...(branch.baseline ? { source: branch.baseline } : {}), ...(secret ? { private: true } : {}) };
      update(t => ({ follow: batch._id, turns: [...t.turns, {
        message: "", reply: "", batch: { id: batch._id, created: batch.created_at, recipe: form, ...from },
      }] }));
      // On a branch building from an image, a trial: the server snapshots
      // what both ran with, in the background.
      if (branch.baseline) {
        void recordTrial({
          thread, batch: { id: batch._id, created: batch.created_at }, baseline: branch.baseline, branch: branch.id,
          proposed: applied.changes, private: secret, update: updateThread,
        });
      }
    } catch (e) { setError(llmErrorText(e)); }
  }

  /** More images as `shot` was made, on new seeds: a batch of their own,
   * the draft and the active image left as they are. */
  async function queueSeeds(shot: Shot, count: number) {
    if (busy || seeding) return;
    setError("");
    setSeeding(true);
    try {
      // What a private turn wrote is in them as it is in the image.
      const said = privateTurn || privateOutput(turns, shot.image._id, liveRun);
      const batch = await moreSeeds(shot.image._id, count, said);
      invalidateQueue(qc);
      const secret = said || !!batch.inputs.private;
      const { source, branch: on = branch.id } = shot.run;
      update(t => ({ turns: [...t.turns, {
        message: "", reply: "", batch: {
          id: batch._id, created: batch.created_at,
          recipe: { ...shot.run.recipe, seed: { mode: "random", value: null }, count },
          branch: on, ...(source ? { source } : {}), ...(secret ? { private: true } : {}),
        },
      }] }));
    } catch (e) {
      if (latest.current.id === thread.id) setError(errorText(e));
    } finally { setSeeding(false); }
  }

  if (!visible) return null;
  const shown = asking?.thread === thread.id ? asking : null;
  // Saved as on its way, with nothing coming: a reload or a close cut it off.
  const interrupted = !shown && thread.sending;
  function editInterrupted() {
    if (!interrupted) return;
    setAttach(undefined);
    update(t => ({ ...inBox(t, interrupted.message, interrupted.attachments), sending: undefined, draftMemory: {
      private: interrupted.private || privateTurn,
      ignoreMemories: [...new Set([...(interrupted.ignoreMemories ?? []), ...ignoreMemories])].slice(0, 100),
    } }));
    input.current?.focus();
  }
  const fix = (message: string) => { update(t => inBox(t, message)); input.current?.focus(); };

  /** The checkpoints an answer compared. Use sets the recipe's, and that is
   * all: off a private turn, the recipe is private from then on too. */
  function adviceOf(turn: Turn | undefined) {
    if (!turn?.advice) return undefined;
    const { other } = turn.advice;
    // Nothing beside it: no answer to a message that asked for edits.
    if (!other && (turn.changes?.length || (pending && turn === openTurn))) return undefined;
    const own = runBarOf(recipe.gen).checkpoint;
    const files = other && own ? (recipe.models?.checkpoints ?? []).filter(f => ckptKey(f) === other.key) : [];
    // Two files under one name: which is meant is the user's to say, in the list.
    const file = files.length === 1 ? files[0] : undefined;
    return <CheckpointCompare advice={turn.advice} inUse={ckptKey(own ? form.checkpoint : recipe.gen?.fixed.checkpoint)} use={file ? {
      disabled: busy,
      run: () => {
        setForm(f => switchCheckpoint(f, file, book));
        if (turn.private) update({ privateRecipe: true });
      },
    } : undefined} />;
  }

  const proposalCard = pending && !(shown?.replaces != null && shown.replaces === openTurn?.id) && (
    <ConversationProposal pending={pending} locks={locks} selected={selected} form={form} busy={busy} advice={adviceOf(openTurn)}
      setPending={next => { if (!busy) update({ pending: next }); }} takeLibrary={takeLibrary}
      retry={() => { if (openTurn) retry(openTurn); }} finish={finish} />
  );
  const recipeShown = phone ? phoneRecipe : showRecipe;
  const beside = recipeShown ? "recipe" : "alone";
  const recipePanel = recipeShown && <ConversationRecipe alone={phone}
    number={active ? number(active) : 0} index={active ? shots.indexOf(active) : -1} {...recipe}
          count={shots.length} select={i => { const shot = shots[i]; if (shot) select(shot); }}
          size={active ? (active.image.width ?? active.run.recipe.width) + " × " + (active.image.height ?? active.run.recipe.height) : ""}
          image={original ?? active?.image.thumb_url ?? ""} portrait={!!active && (active.image.height ?? 0) > (active.image.width ?? 0)}
          imageSeed={active && seeds.get(active.image._id) != null ? { number: number(active), seed: seeds.get(active.image._id)! } : undefined}
          locks={locks} toggle={toggle}
          brief={<ConversationBrief branch={branch} branches={branches} label={label} busy={busy}
            edit={changeBrief} undo={() => update(undoBrief)} openBranch={openBranch}
            restore={branch.baseline && !busy ? () => void backToBaseline() : undefined} />} />;
  return (
    <CalibrationHost workflow={form.workflow} checkpoints={runnable(recipe.models?.checkpoints ?? [])} thread={thread.key!} private={secret}
      blocked={blocked ?? (busy ? "Wait for the answer" : null)} where={where} use={usePicked} started={run => runStarted(run)}
      body={checkpoint => queueBody({ ...form, checkpoint: checkpoint ?? form.checkpoint })}>
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm"
      onTouchStart={event => {
        swipe.current = null;
        if (!phone || event.touches.length !== 1) return;
        const target = event.target as Element;
        if (!event.currentTarget.contains(target) || target.closest("input, textarea, select, [contenteditable], [role=slider], dialog")) return;
        // Leave horizontal carousels and strips to their own touch handling.
        for (let el: Element | null = target; el && el !== event.currentTarget; el = el.parentElement) {
          if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
        }
        const touch = event.touches[0];
        swipe.current = { x: touch.clientX, y: touch.clientY };
      }}
      onTouchCancel={() => { swipe.current = null; }}
      onTouchEnd={event => {
        const start = swipe.current;
        swipe.current = null;
        if (!phone || !start || event.touches.length) return;
        const touch = event.changedTouches[0];
        const dx = touch.clientX - start.x;
        if (Math.abs(dx) >= 60 && Math.abs(dx) > 2 * Math.abs(touch.clientY - start.y)) {
          setPhoneView(dx < 0 ? "recipe" : "chat");
        }
      }}>
      <div className={cn("flex min-h-0 flex-1 flex-col", ROW)}>
      <div className={cn("flex min-h-0 flex-1 gap-1", phone ? "flex-col" : "pt-3")}>
        {!phone && <ConversationThreads beside={beside} folded={folded} threads={threads} busy={busy} open={switchTo} start={newConversation}
          rename={(t, name) => updateThread(t.id, { name })} remove={t => void remove(t)} />}
        <section {...adding.drop} className={cn("relative mx-auto flex min-h-0 w-full min-w-0 flex-col px-3 pb-4 motion-safe:transition-[max-width] motion-safe:duration-200 motion-safe:ease-out", folded ? "max-w-3xl lg:max-w-[62rem]" : "max-w-3xl",
          phoneRecipe ? "shrink-0 pb-0" : "flex-1")}>
          {phone ? <PhoneConversationHeader nav={openNav}
            away={timeline.away && !phoneRecipe} recipe={phoneRecipe} select={setPhoneView}
            modes={phoneModes} tools={phoneTools} status={phoneStatus} threads={threads} busy={busy}
            open={switchTo} start={newConversation} rename={(t, name) => updateThread(t.id, { name })} remove={t => void remove(t)} />
            : <div className="flex items-center gap-2 pb-2">
            <ConversationListButton folded={folded} setFolded={setFolded} beside={beside} threads={threads} busy={busy} open={switchTo} start={newConversation}
              rename={(t, name) => updateThread(t.id, { name })} remove={t => void remove(t)} />
            <InlineRename className="min-w-0" textClassName="truncate font-semibold" label="conversation" value={threadLabel(thread)}
              onCommit={name => { if (name) update({ name }); }} />
            <Tooltip content="New conversation" bubble className={cn("shrink-0", !folded && LIST_HIDES[beside])}>
              <Button aria-label="New conversation" size="iconSm" disabled={busy} onClick={newConversation}><Plus size={14} /></Button>
            </Tooltip>
            {/* The list, where it is beside, holds each one's menu. */}
            <Tooltip content="Delete conversation" bubble className={cn("shrink-0", !folded && LIST_HIDES[beside])}>
              <Button aria-label="Delete conversation" size="iconSm" variant="ghost" disabled={busy} onClick={() => void remove()}><Trash2 size={14} /></Button>
            </Tooltip>
            <Button className="ml-auto shrink-0" size="iconSm" variant="ghost" active={showRecipe} aria-expanded={showRecipe}
              aria-label={showRecipe ? "Hide recipe" : "Show recipe"}
              onClick={() => setShowRecipe(v => !v)}><SlidersHorizontal size={17} /></Button>
          </div>}
          {!phoneRecipe && <>
          {adding.over && <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand-400 bg-surface/85 font-medium">
            <ImagePlus size={18} />Drop images
          </div>}
          <div className="relative min-h-0 flex-1">
            <ConversationTimeline scroller={timeline.ref} thread={thread} log={log} from={from} showFrom={showFrom}
              shown={shown} busy={busy} vision={!!model?.vision} ready={!!ready} hasPrompt={!!form.prompt} privateTurn={privateTurn}
              active={active} select={select} fix={fix} take={busy ? undefined : takeImage} takeLibrary={busy ? undefined : takeLibrary}
              build={{ baseline: branch.baseline, run: busy ? undefined : build }} verdict={verdictFor}
              compare={shot => ({ options: compareOptions(shot), pick: other => startCompare(shot, other) })} compareCard={compareCard}
              seeds={busy ? undefined : { run: (shot, count) => void queueSeeds(shot, count), pending: seeding }}
              generate={{ run: () => void queue(), pending: queuePending, blocked, warn: noNegative }}
              retry={ready && !busy ? retry : undefined} editLast={id => void editLast(id)}
              ignore={ids => setIgnoreMemories(ids)} ignored={ignoreMemories}
              adviceOf={adviceOf} proposalCard={proposalCard} runCard={runCard} edits={edits} review={review}
              interrupted={interrupted ? { ...interrupted, retry: () => void ask({ ...interrupted, typed: false, resent: true }), edit: editInterrupted } : undefined} />
            {timeline.away && (
              <Button size="sm" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-panel" onClick={timeline.toBottom}>
                <ArrowDown size={14} />Scroll to bottom
              </Button>
            )}
          </div>
          {storage && <p className="text-red-300" role="alert">
            {storage === "refused" ? "Part of this conversation couldn’t be saved for your other devices."
              : `${storage === "full" ? "Browser storage is full." : "Browser storage unavailable."} Changes are only in memory.`}
          </p>}
          {thread.gone === "kept" ? <p className="flex flex-wrap items-center gap-2 py-1 text-neutral-200" role="status">
            Deleted on another device
            <Button size="sm" variant="primary" className={TAP} onClick={() => session.keep(thread.id)}>Keep</Button>
            <Button size="sm" variant="dangerSoft" className={TAP} disabled={busy} onClick={() => void switchTo(nextThread(), true)}>Delete here</Button>
          </p> : thread.elsewhere && <p className="flex flex-wrap items-center gap-2 py-1 text-neutral-200" role="status">
            Recipe changed on another device
            <Button size="sm" variant="primary" className={TAP} disabled={busy} onClick={takeElsewhere}>Use it</Button>
          </p>}
          {error && <p className="max-h-20 overflow-auto text-red-300" role="alert">{error}</p>}
          {savedMemory?.thread === thread.id && <SavedMemory id={savedMemory.id} created={savedMemory.created} undone={() => setSavedMemory(undefined)} />}
          {ignoreMemories.length > 0 && <p role="status" className="text-xs text-muted">
            Skipping {ignoreMemories.length} {ignoreMemories.length === 1 ? "memory" : "memories"} on the next turn.
            <Button type="button" size="sm" variant="ghost" onClick={() => setIgnoreMemories([])}>Clear exclusions</Button>
          </p>}
          <ConversationComposer compact={phone && timeline.away} input={input} session={session} thread={thread.id} send={submit}
            model={model} waiting={!!pending} sending={!!asking} stop={stop} busy={busy} hasPrompt={!!form.prompt}
            privateTurn={privateTurn} setPrivateTurn={setPrivateTurn}
            memoryPreview={model ? text => previewTurnMemory({
              text, characters: form.characters, checkpoint: form.checkpoint ?? "", workflow: form.workflow,
              private: privateTurn, ignore_memories: ignoreMemories, thread: thread.key, attach: staged ? staged.flatMap(a => "library" in a ? [a.library] : []) : include && reference && model.vision ? [reference] : [],
              // One of the user's own goes with the message, whatever memory shares.
            }).then(got => staged && (privateTurn || staged.some(a => "picture" in a)) && !block ? { ...got, attach: staged.map((_, i) => `own ${i}`) } : got) : undefined}
            memoryPreviewKey={JSON.stringify([thread.id, form.characters, form.checkpoint, form.workflow, privateTurn, ignoreMemories, include, reference, staged, block, model?.model])}
            image={{ thread: thread.key!, staged, block, pending: adding.pending, add: adding.add, remove: a => update(t => { const left = t.staged?.filter(x => !sameAttachment(x, a)); return { staged: left?.length ? left : undefined }; }) }}
            attach={model?.vision && reference && !privateTurn ? {
              checked: include, number: active ? number(active) : undefined, set: checked => setAttach({ id: reference, checked }),
            } : undefined}
            variants={variants} setVariants={setVariants} experiment={experimentPanel}
            queue={{ run: () => void queue(), count: form.count, pending: queuePending, blocked, warn: noNegative }} />
          </>}
        </section>
        {recipePanel}
      </div>
      </div>
    </div>
    </CalibrationHost>
  );
}
