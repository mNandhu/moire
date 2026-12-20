import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, PencilLine, RotateCcw, SlidersHorizontal, Play, Plus, Sparkles, Trash2, Ellipsis, Loader2, MessagesSquare } from "lucide-react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CharacterTag, ConversationReply, ModelSays, unpackReply } from "./ConversationReply";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { InlineRename } from "@/components/ui/InlineRename";
import { Picker } from "@/components/ui/Picker";
import { Skeleton } from "@/components/ui/Skeleton";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { AssistantContext } from "@/features/llm/components/AssistantProvider";
import { feedbackOf, useAskCheck, useEditPrompt, useFeedback, useLlmConnection, useLlmStatus, usePendingCheck, useWritePrompt, type Feedback } from "@/features/llm/lib/llmApi";
import { ModelSwitch } from "@/features/llm/components/ModelSwitch";
import { editContext } from "@/features/llm/lib/promptChanges";
import { type Batch, fetchRemix, remixKey, useConversationBatches, useGenerators } from "../lib/generate";
import { formFromRemix } from "../lib/remixForm";
import { remixWorkflow } from "./Remix";
import { ConversationLibrary } from "./ConversationLibrary";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { batchProgress, shownImages } from "../lib/batches";
import { durationWords } from "@/lib/format";
import { promptTerms } from "../lib/prompt/promptOutline";
import type { BoardLayer } from "../lib/promptBoard";
import { useLiveQueue } from "../hooks/useLiveQueue";
import { legWhen } from "./QueueFrames";
import { ConversationRecipe, type RecipeProps } from "./ConversationRecipe";
import { ConversationOutput, useOutputUrl } from "./ConversationOutput";
import { applyProposal, protectedBy, writtenProposal, type Proposal } from "./conversationLocks";
import { conversationContext, newThread, readThreads, recipeEdits, restore, storageKey, type Thread, type Turn } from "./conversationState";

type Props = RecipeProps & {
  visible: boolean;
  board: BoardLayer[];
  blocked: string | null;
  queuePending: boolean;
  enqueue: () => Promise<Batch>;
  switchDraft: (draft: GenerateForm) => void;
};

export function Conversation({ visible, board, blocked, queuePending, enqueue, switchDraft, ...recipe }: Props) {
  const { form, setForm } = recipe;
  const [showRecipe, setShowRecipe] = useState(true);
  const [threads, setThreads] = useState(() => readThreads(form));
  const thread = threads[0];
  const { text, locks, turns, pending } = thread;
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false);
  const [variants, setVariants] = useState(1);
  const [attach, setAttach] = useState<{ id: string; checked: boolean }>();
  const assistant = useContext(AssistantContext);
  const confirm = useConfirm();
  const { data: status } = useLlmStatus();
  const { data: connections } = useLlmConnection();
  const model = status && status.configured && status.ok ? { vision: status.vision, model: status.model } : null;
  const write = useWritePrompt();
  const edit = useEditPrompt();
  const busy = write.isPending || edit.isPending || queuePending;
  const qc = useQueryClient();
  const { data: generators } = useGenerators();
  /** A turn on its way: `replaces`, the turn a retry stands in for, hidden meanwhile. */
  const [asking, setAsking] = useState<{ message: string; thread: number; replaces?: number } | null>(null);
  const runs = turns.flatMap(t => t.batch ? [t.batch] : []);
  const queries = useConversationBatches(visible ? runs.map(r => r.id) : []);
  const batches = queries.map((q, i) => q.data?.created_at === runs[i].created ? q.data : undefined);
  const groups = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].map(image => ({ image, run: runs[i] }));
  });
  const shots = groups.flat();
  // Each output's own seed: its request's.
  const seeds = new Map(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => [o.image_id, r.seed] as const)) ?? []));
  const activeIndex = shots.findIndex(s => s.image._id === thread.active);
  const active = shots[activeIndex];
  const activeId = active?.image._id;
  const original = useOutputUrl(activeId);
  const reference = activeId ?? form.remix?.image ?? assistant?.reference;
  const include = attach && attach.id === reference ? attach.checked : !activeId || !!assistant?.settings?.attach_latest;
  const feedback = useFeedback(activeId ?? "", !!activeId && !!model?.vision, true);
  const timeline = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  // At the bottom, the view follows what arrives (outputs, a proposal).
  const pinned = useRef(true);
  const update = (patch: Partial<Thread>) => setThreads(prev =>
    prev.map(t => t.id === thread.id ? { ...t, ...patch } : t));
  const toggle = (key: string) => update({ locks: locks.includes(key) ? locks.filter(k => k !== key) : [...locks, key] });

  // Generate owns the active draft. Inactive threads keep their own copies.
  useEffect(() => {
    if (!visible) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([{ ...threads[0], draft: form }, ...threads.slice(1)]));
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [threads, form, visible]);

  const newest = runs[runs.length - 1];
  const latestImage = shots.find(s => s.run === newest)?.image._id;
  // Queue clears the batch name. Any other change means the user has moved on.
  const unchanged = newest && JSON.stringify({ ...newest.recipe, name: null }) === JSON.stringify({ ...form, name: null });
  useEffect(() => {
    if (thread.follow && latestImage && newest?.id === thread.follow) {
      setThreads(prev => prev.map(t => t.id === thread.id && t.follow === thread.follow
        ? { ...t, active: unchanged && !t.pending ? latestImage : t.active, follow: undefined } : t));
    }
  }, [thread.follow, thread.id, latestImage, newest?.id, unchanged]);

  useLayoutEffect(() => {
    const el = timeline.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const measure = () => {
      const away = el.scrollHeight - el.scrollTop - el.clientHeight > 8;
      pinned.current = !away;
      setAwayFromBottom(away);
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
      measure();
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [thread.id, turns.length, visible]);

  function switchTo(target: Thread, discard = false) {
    if (busy || target.id === thread.id) return;
    const others = threads.slice(1).filter(t => t.id !== target.id);
    setThreads([target, ...(discard ? [] : [{ ...thread, draft: form }]), ...others]);
    switchDraft(restore(target.draft));
    setError("");
    setAttach(undefined);
    assistant?.attach(undefined);
    input.current?.focus();
  }
  function fresh() {
    return newThread(Math.max(...threads.map(t => t.id)) + 1, {
      ...DEFAULT_FORM, workflow: form.workflow, checkpoint: form.checkpoint, width: form.width, height: form.height,
      sampling: form.sampling, count: form.count, perRequest: form.perRequest,
    });
  }
  const newConversation = () => switchTo(fresh());
  function selection(shot: typeof shots[number]) {
    return { active: shot.image._id, follow: undefined,
      selections: { ...thread.selections, [shot.run.id]: shot.image._id } };
  }
  function select(index: number) {
    const shot = shots[index];
    if (shot) update(selection(shot));
  }
  /** What the user changed since the model's last turn, grouped. */
  const edits = thread.seen ? recipeEdits(restore(thread.seen), form) : [];
  const editsTurn = (): Turn[] => edits.length ? [{ message: "", reply: "", edits }] : [];
  /** `took` added to the thread after the edits so far, the recipe now
   * `next`. A proposal still waiting stays the last turn: Apply and Dismiss
   * settle it. */
  function logged(took: Turn, next: GenerateForm) {
    const before = pending ? turns.slice(0, -1) : turns;
    return { seen: next, turns: [...before, ...editsTurn(), took, ...(pending ? [turns[turns.length - 1]] : [])] };
  }
  /** Take an output's settings and seed into the draft, and its prompt too
   * when asked. Count and batch size stay as they are. */
  function takeImage(shot: typeof shots[number], withPrompt: boolean, message = "") {
    const recipe = restore(shot.run.recipe);
    const seed = seeds.get(shot.image._id);
    const settings = {
      workflow: recipe.workflow, checkpoint: recipe.checkpoint, width: recipe.width, height: recipe.height,
      sampling: recipe.sampling, seed: seed != null ? { mode: "fixed" as const, value: seed } : recipe.seed,
    };
    const next = withPrompt ? { ...recipe, ...settings, count: form.count, perRequest: form.perRequest, name: null } : { ...form, ...settings };
    setForm(next);
    const n = shots.indexOf(shot) + 1;
    const took = { message, recipe: true, reply: withPrompt ? `Using the prompt, settings and seed of #${n}` : `Using the settings and seed of #${n}` };
    update({ text: "", ...selection(shot), ...logged(took, next) });
  }
  /** The same from a library image the model showed: read as Remix reads
   * it, on its own workflow when set up (the same seed where that repeats
   * it), else the built-in. */
  async function takeLibrary(id: string, withPrompt: boolean) {
    setError("");
    try {
      const doc = await qc.fetchQuery({ queryKey: remixKey(id, true), queryFn: () => fetchRemix(id) });
      const { gen } = remixWorkflow(generators, doc);
      const target = gen?.ready ? gen : generators?.find(g => g.kind === "builtin");
      if (!target) throw new Error("No workflow is set up to make this image");
      const own = target === gen;
      // Asked for its seed: kept, even where another workflow may not repeat it.
      const recipe = formFromRemix(doc, target, "same", form, own);
      const settings = {
        workflow: recipe.workflow, checkpoint: recipe.checkpoint, width: recipe.width, height: recipe.height,
        sampling: recipe.sampling, seed: recipe.seed,
      };
      const next = withPrompt ? { ...recipe, count: form.count, perRequest: form.perRequest, name: null } : { ...form, ...settings };
      setForm(next);
      const took = { message: "", recipe: true, images: [id],
        reply: withPrompt ? "Using the prompt, settings and seed of this image" : "Using the settings and seed of this image" };
      update(logged(took, next));
    } catch (e) { setError(errorText(e)); }
  }

  async function submit() {
    if (!model || busy || !text.trim() || pending) return;
    const message = text.trim();
    const jump = /^(?:go back to|restore|use) (?:image )?#(\d+)$/i.exec(message);
    if (jump) {
      const shot = shots[Number(jump[1]) - 1];
      if (!shot) { setError("That image isn’t in this conversation."); return; }
      setError("");
      takeImage(shot, true, message);
      return;
    }
    await ask(message);
  }

  // When the newest batch's picked output has its Insights, the model takes
  // a turn on its own: how it came out, and what it would change. Viewing an
  // image picks nothing; a batch that ends with one image picks it.
  const lastTurn = turns[turns.length - 1];
  const lastIndex = lastTurn?.batch ? runs.indexOf(lastTurn.batch) : -1;
  const lastGroup = groups[lastIndex] ?? [];
  const lastSettled = !!batches[lastIndex] && !["running", "paused"].includes(batches[lastIndex]!.state);
  const target = lastTurn?.reviewed ? undefined : lastTurn?.picked
    ? lastGroup.find(s => s.image._id === lastTurn.picked) : lastSettled && lastGroup.length === 1 ? lastGroup[0] : undefined;
  const targetId = target?.image._id ?? "";
  const checkOn = !!target && !!model?.vision;
  const targetFeedback = useFeedback(targetId, checkOn, true);
  const targetChecked = !!targetFeedback.data && !targetFeedback.data.outdated;
  // The image up for review gets its check: queued on the server, which
  // waits for its thumbnail and tags and skips one already queued, so the
  // wait shown is a real one. Asked again for each outdated result.
  const targetPending = usePendingCheck(targetId, checkOn && !targetChecked);
  const askCheck = useAskCheck(targetId);
  const checkFailed = targetPending.data?.failed || (askCheck.isError ? errorText(askCheck.error) : "");
  const checkKey = `${targetId} ${targetFeedback.data?.at ?? ""}`;
  const checkAsked = useRef<string>(undefined);
  useEffect(() => {
    if (!checkOn || targetChecked || !targetFeedback.isFetched || !targetPending.isFetched) return;
    if (targetPending.data?.pending || checkFailed || askCheck.isPending || checkAsked.current === checkKey) return;
    checkAsked.current = checkKey;
    askCheck.mutate();
  });
  const review = visible && model && !busy && !pending && target && targetChecked ? target : undefined;
  // The review turn is asked once per batch; one that failed waits for
  // the user to ask again.
  const reviewing = useRef<number>(undefined);
  const [reviewFailed, setReviewFailed] = useState<number>();
  useEffect(() => {
    if (!review || reviewing.current === review.run.id) return;
    reviewing.current = review.run.id;
    void ask(reviewMessage(review), true, turns, { shot: review, feedback: targetFeedback.data ?? undefined })
      .then(ok => { if (!ok) setReviewFailed(review.run.id); });
  });
  function reviewMessage(shot: typeof shots[number]) {
    return `The check of image #${shots.indexOf(shot) + 1} just came in. Say briefly how it turned out against the prompt, `
      + "and suggest what to change next, if anything.";
  }
  function reviewAgain() {
    reviewing.current = undefined;
    setReviewFailed(undefined);
  }
  /** Pick the newest batch's image for the model to review (and view it). */
  function pick(shot: typeof shots[number]) {
    update({ ...selection(shot), turns: turns.map((t, i) => i === turns.length - 1 ? { ...t, picked: shot.image._id } : t) });
  }

  /** One model turn: the user's message, or the model's own look at new
   * Insights (`auto`: no message shown). The message box is cleared, and
   * given back on failure, only for a message sent from it (`typed`).
   * Resolves whether an answer came. */
  async function ask(message: string, auto = false, base: Turn[] = turns,
    about?: { shot: typeof shots[number]; feedback?: Feedback }, replaces?: number, typed = !auto): Promise<boolean> {
    if (!model) return false;
    // The image asked about: the one picked for review, else the one viewed.
    const fb = about ? about.feedback : feedback.data?.outdated ? undefined : feedback.data ?? undefined;
    const image = about ? about.shot.image._id : reference;
    const attachIt = about ? true : include;
    setError("");
    // Shown at once: the message as sent, and the reply on its way.
    setAsking({ message: auto ? "" : message, thread: thread.id, replaces });
    if (typed) update({ text: "" });
    const common = {
      text: message, characters: form.characters, checkpoint: form.checkpoint, workflow: form.workflow,
      variants, reference_id: model.vision && attachIt ? image : undefined, chat: true,
      conversation: conversationContext({ ...thread, turns: [...base, ...editsTurn()] }, form, fb,
        (about?.shot ?? active)?.run.recipe.prompt),
    };
    try {
      let options: Proposal[];
      if (form.prompt.trim() || form.characters.length) {
        const negative = [form.negativePreset?.text, form.negative].filter(Boolean).join(", ");
        const result = await edit.mutateAsync({
          ...common, ...editContext(form.prompt, board),
          negative_tags: promptTerms(negative).filter(t => t.kind === "tag").map(t => t.name),
        });
        options = result.variants.map(v => ({
          reply: v.reply || v.reason || "", title: "", dropped: v.dropped ?? [], images: v.images ?? [], calls: v.calls ?? [],
          changes: [
            ...v.changes.map(c => ({ ...c, field: "Prompt" as const })),
            ...(v.negative ?? []).map(c => ({ ...c, field: "Negative" as const })),
            ...v.characters.flatMap((after, slot) => after === form.characters[slot] ? [] : [{
              field: "Characters" as const, slot, before: form.characters[slot] ?? "", after,
            }]),
          ],
        }));
      } else {
        options = (await write.mutateAsync(common)).variants.map(writtenProposal);
      }
      if (!options.length) throw new Error("No answer came back. Try rephrasing your request.");
      const name = !base.length && thread.name === "New conversation"
        ? options[0].title || message.split(/\s+/).slice(0, 6).join(" ") : thread.name;
      // A question answered with nothing to change is just a reply.
      const proposes = options.some(o => o.changes.length);
      // The newest batch is reviewed once its image up for review is.
      const reviews = auto && !!about && about.shot.image._id === targetId;
      const before = reviews ? base.map((t, i) => i === base.length - 1 && t.batch ? { ...t, reviewed: true } : t) : base;
      update({
        name, follow: undefined, seen: form,
        turns: [...before, ...editsTurn(), {
          message, ...(auto ? { auto: true, ...(about ? { about: about.shot.image._id } : {}) } : {}),
          reply: proposes ? "" : options[0].reply || "I have nothing to change for that.",
          ...(!proposes && options[0].images.length ? { images: options[0].images } : {}),
          ...(!proposes && options[0].calls.length ? { calls: options[0].calls } : {}),
        }],
        pending: proposes ? { options, base: form, option: 0, skipped: [] } : undefined,
      });
      return true;
    } catch (e) {
      setError(errorText(e));
      // The message goes back to the box, to send again.
      if (typed) update({ text: message });
      return false;
    } finally { setAsking(null); }
  }

  // The last thing said is the user's message and its answer changed
  // nothing yet: it can be taken back to edit.
  const retakable = !busy && lastTurn?.message && !lastTurn.auto && !lastTurn.batch && !lastTurn.recipe ? turns.length - 1 : -1;
  /** Take the last message back into the box, dropping the model's turn. */
  function editLast(i: number) {
    update({ text: turns[i].message, pending: undefined, turns: turns.slice(0, i) });
    input.current?.focus();
  }

  /** Ask a turn's message again: the latest one is replaced (hidden at
   * once), an older one is asked again at the end. */
  async function retry(turn: Turn) {
    if (busy || !model) return;
    const i = turns.indexOf(turn);
    // A review is asked about the same image, with its check.
    const shot = turn.about ? shots.find(s => s.image._id === turn.about) : undefined;
    const about = shot ? { shot, feedback: (await feedbackOf(qc, shot.image._id).catch(() => null)) ?? undefined } : undefined;
    if (i === turns.length - 1) void ask(turn.message, !!turn.auto, turns.slice(0, -1), about, i, false);
    else void ask(turn.message, !!turn.auto, turns, about, undefined, false);
  }

  const proposal = pending?.options[pending.option];
  const selected = proposal?.changes.filter((c, i) => !pending?.skipped.includes(i) && !protectedBy(c, locks)) ?? [];
  // Only fields a proposal can overwrite make it stale. In particular a
  // default checkpoint arriving after the first message must not block Apply.
  const editable = (f: GenerateForm) => JSON.stringify([f.prompt, f.negative, f.characters]);
  const stale = pending && editable(pending.base) !== editable(form);
  function finish(apply: boolean) {
    if (!pending || !proposal || (apply && stale)) return;
    if (apply) setForm(applyProposal(form, selected, locks));
    // The model knows what it changed; the user's own edits stay to log.
    const known = thread.seen ? restore(thread.seen) : pending.base;
    update({
      pending: undefined, seen: apply ? applyProposal(known, selected, locks) : thread.seen,
      turns: turns.map((t, i) => i !== turns.length - 1 ? t : {
        ...t, reply: proposal.reply, title: proposal.title || undefined,
        ...(proposal.images.length ? { images: proposal.images } : {}),
        ...(proposal.calls.length ? { calls: proposal.calls } : {}),
        changes: apply ? selected : proposal.changes, dismissed: !apply || undefined, recipe: apply || undefined,
        ...(apply && pending.skipped.length
          ? { declined: proposal.changes.filter((_, i) => pending.skipped.includes(i)) } : {}),
      }),
    });
  }

  async function queue() {
    if (blocked || busy || pending) return;
    setError("");
    try {
      const batch = await enqueue();
      update({ follow: batch._id, turns: [...turns, {
        message: "", reply: "", batch: { id: batch._id, created: batch.created_at, recipe: form },
      }] });
    } catch (e) { setError(errorText(e)); }
  }

  if (!visible) return null;
  const title = (t: Thread) => {
    const first = t.turns[0];
    if (first && t.name === first.message.split(/\s+/).slice(0, 6).join(" ")) {
      if (first.title) return first.title;
      // Early conversations kept a written prompt's name as the reply.
      const { reply, changes } = unpackReply(first);
      if (changes?.length && reply && reply.length < 55 && reply !== "Suggested changes") return reply;
      return t.name.split(",")[0] || t.name;
    }
    return t.name;
  };
  async function remove() {
    const ok = await confirm({ title: "Delete this conversation?", message: "Generated images and batches will be kept.",
      confirmLabel: "Delete", tone: "danger" });
    if (ok) switchTo(threads[1] ?? fresh(), true);
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="flex min-h-0 flex-1 flex-col gap-1 pt-3 md:flex-row">
          <aside className="hidden w-48 shrink-0 flex-col overflow-y-auto gap-2 border-r border-line px-3 lg:flex">
            <Button className="shrink-0" disabled={busy} onClick={newConversation}><Plus size={15} />New conversation</Button>
            {threads.map((t, i) => (
              <Button key={t.id} variant="ghost" active={i === 0} disabled={busy} className="shrink-0 justify-start" onClick={() => switchTo(t)}>
                <span className="truncate">{title(t)}</span>
              </Button>
            ))}
          </aside>
        <section className="mx-auto flex h-[70dvh] min-w-0 max-w-3xl flex-col px-3 pb-4 md:h-auto md:flex-1">
          <div className="flex items-center gap-2 pb-2">
            {threads.length > 1 && <div className="shrink-0 lg:hidden">
              <Picker aria-label="Conversations" value={String(thread.id)} disabled={busy}
                options={threads.map(t => ({ value: String(t.id), label: title(t) }))}
                onChange={id => { const t = threads.find(t => String(t.id) === id); if (t) switchTo(t); }}
                trigger={() => <span className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised"><MessagesSquare size={16} /></span>} />
            </div>}
            <InlineRename className="min-w-0" textClassName="truncate font-semibold" label="conversation" value={title(thread)}
              onCommit={name => { if (name) update({ name }); }} />
            <Button className="shrink-0 lg:hidden" aria-label="New conversation" size="iconSm" disabled={busy} onClick={newConversation}>
              <Plus size={14} />
            </Button>
            {!busy && <DropdownMenu aria-label="Conversation options" size="sm" icon={<Ellipsis size={16} />} items={[
              { label: "Delete conversation", variant: "danger", icon: <Trash2 size={14} />, onClick: () => void remove() },
            ]} />}
            <Button className="ml-auto shrink-0" size="iconSm" variant="ghost" active={showRecipe} aria-expanded={showRecipe}
              aria-label={showRecipe ? "Hide recipe" : "Show recipe"}
              onClick={() => setShowRecipe(v => !v)}><SlidersHorizontal size={17} /></Button>
          </div>
          <div className="relative min-h-0 flex-1">
            <div ref={timeline} role="region" aria-label="Conversation history" className="h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <div className="space-y-4 break-words px-1 pb-4">
                {!turns.length && asking?.thread !== thread.id && <p className="py-12 text-center text-muted">
                  {form.prompt ? "Describe a change to your current prompt." : "Describe the image you want to make."}
                </p>}
                {turns.map((turn, i) => {
                  const run = turn.batch;
                  // The newest settled turn offers to render what it left in the recipe.
                  const last = i === turns.length - 1 && !pending
                    && (turn.recipe || (!!turn.changes?.length && !turn.dismissed && turn.reply !== "Dismissed"));
                  if (asking?.replaces === i && asking.thread === thread.id) return null;
                  if (turn.edits) return <EditsNote key={i} edits={turn.edits} />;
                  if (!run) return (
                    <div key={i} className="space-y-2">
                      {turn.message && !turn.auto && <div className="flex items-center justify-end gap-1">
                        {i === retakable && <Button size="iconSm" variant="ghost" aria-label="Edit message" className="shrink-0 text-muted"
                          onClick={() => editLast(i)}><Pencil size={13} /></Button>}
                        <p className="w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-raised px-4 py-2">{turn.message}</p>
                      </div>}
                      <ConversationReply turn={turn}
                        retry={turn.message && !turn.recipe && !pending && !busy && model ? () => retry(turn) : undefined} library={turn.images?.length
                        ? <ConversationLibrary ids={turn.images} take={busy ? undefined : takeLibrary} /> : undefined} action={last && (
                        <Button size="sm" variant="primary" pending={queuePending} disabled={busy || !!blocked} onClick={queue}>
                          <Play size={13} />Generate
                        </Button>
                      )} />
                    </div>
                  );
                  const j = runs.indexOf(run);
                  const batch = batches[j];
                  const group = groups[j] ?? [];
                  const picked = group.find(s => s.image._id === thread.active)
                    ?? group.find(s => s.image._id === thread.selections?.[run.id]) ?? group[0];
                  // A cancelled request's images won't come: out of the count.
                  const asked = (r: Batch["requests"][number]) => Math.max(r.images ?? 1, r.outputs.length);
                  const kept = batch?.requests.filter(r => r.state !== "cancelled" || r.outputs.length) ?? [];
                  const expected = kept.reduce((n, r) => n + asked(r), 0);
                  const cancelled = batch?.requests.filter(r => r.state === "cancelled" && !r.outputs.length)
                    .reduce((n, r) => n + asked(r), 0) ?? 0;
                  const arriving = batch?.requests.some(r => r.outputs.some(o => o.arriving));
                  const hidden = batch?.requests.flatMap(r => r.outputs).filter(o => o.hidden).length ?? 0;
                  return (
                    <div key={i} className="space-y-3">
                      <div className="flex items-center gap-2 rounded-lg bg-surface px-3 py-1 text-xs text-muted">
                        {batch?.state === "running" && <Loader2 size={14} className="shrink-0 animate-spin text-brand-300" />}
                        {batch ? <Link className="flex min-w-0 items-center gap-2 hover:text-brand-300" to={`/generations/${run.id}`}
                          state={{ back: "/generate?mode=conversation" }}>
                          <span className="capitalize">{batch.state === "running" ? "Generating" : batch.state}</span>
                          <span className="shrink-0 tabular-nums">{group.length}/{expected}</span>
                          {cancelled > 0 && <span className="shrink-0">· {cancelled} cancelled</span>}
                          <span className="truncate">{batch.name}</span>
                        </Link>
                          : queries[j]?.isPending ? "Loading batch…" : "Batch unavailable"}
                        {(batch?.state === "running" || batch?.state === "paused") ? <BatchClock id={run.id} />
                          : batch && <BatchTook batch={batch} />}
                      </div>
                      {picked && (
                        <ConversationOutput key={picked.image._id} image={picked.image} number={shots.indexOf(picked) + 1}
                          vision={!!model?.vision} active={active === picked} select={() => update(selection(picked))}
                          fix={message => { update({ text: message.slice(0, 1000) }); input.current?.focus(); }}
                          take={busy ? undefined : withPrompt => takeImage(picked, withPrompt)}
                          pick={i === turns.length - 1 && !turn.reviewed && group.length > 1 && model?.vision
                            ? { picked: turn.picked === picked.image._id, onPick: () => pick(picked) } : undefined}
                          strip={group.length > 1 && (
                        <div className="flex flex-wrap gap-2 p-1" role="group" aria-label={`Batch ${run.id} images`}>
                          {group.map(shot => {
                            const n = shots.indexOf(shot) + 1;
                            return (
                              <button key={shot.image._id} aria-label={`Select image #${n}`} aria-pressed={picked === shot}
                                onClick={() => update(selection(shot))}
                                className="relative h-16 w-14 shrink-0 overflow-hidden rounded-lg bg-raised aria-pressed:ring-2 aria-pressed:ring-brand-400">
                                {shot.image.thumb_url && <img loading="lazy" src={shot.image.thumb_url} className="h-full w-full object-cover" alt="" />}
                                <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-2xs text-white">#{n}</span>
                              </button>
                            );
                          })}
                        </div>
                          )} />
                      )}
                      {arriving && <p className="text-xs text-muted">Importing outputs…</p>}
                      {hidden > 0 && <p className="text-xs text-muted">{hidden} hidden by the sensitivity filter</p>}
                    </div>
                  );
                })}
                {edits.length > 0 && <EditsNote edits={edits} live />}
                {target && checkOn && !asking && targetChecked && reviewFailed === target.run.id && (
                  <p className="flex items-center gap-2 text-sm text-muted">
                    <Sparkles size={15} className="shrink-0 text-muted" />
                    No word yet on how image #{shots.indexOf(target) + 1} went
                    <Button variant="ghost" size="sm" disabled={busy} onClick={reviewAgain}>Ask again</Button>
                  </p>
                )}
                {target && checkOn && !review && !asking && !targetChecked && (checkFailed && !askCheck.isPending ? (
                  <p className="flex items-center gap-2 text-sm text-muted" role="alert">
                    <Sparkles size={15} className="shrink-0 text-muted" />
                    Couldn't check image #{shots.indexOf(target) + 1}
                    <Button variant="ghost" size="sm" onClick={() => askCheck.mutate()}>Check again</Button>
                  </p>
                ) : (
                  <p className="flex items-center gap-2 text-sm text-muted" role="status" aria-label="Waiting for the check">
                    <Sparkles size={15} className="shrink-0 animate-pulse text-brand-300" />
                    Waiting for the check of image #{shots.indexOf(target) + 1} to say how it went
                  </p>
                ))}
                {asking && asking.thread === thread.id && (
                  <div className="space-y-2" aria-busy="true" aria-label="Waiting for the reply">
                    {asking.message && <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-raised px-4 py-2">{asking.message}</p>}
                    <div className="flex gap-2">
                      <Sparkles size={15} className="mt-0.5 shrink-0 animate-pulse text-brand-300" />
                      <div className="flex-1 space-y-2 pt-1">
                        <Skeleton className="h-3 w-4/5" />
                        <Skeleton className="h-3 w-3/5" />
                      </div>
                    </div>
                  </div>
                )}
                {proposal && pending && asking?.replaces !== turns.length - 1 && (
                  <div className="space-y-2 py-1">
                  <ModelSays calls={proposal.calls} reply={proposal.reply} />
                  {proposal.images.length > 0 && <ConversationLibrary ids={proposal.images} take={busy ? undefined : takeLibrary} />}
                  <div className="flex flex-wrap items-center gap-2">
                    {!proposal.reply && !proposal.calls.length && <Sparkles size={14} className="shrink-0 text-brand-300" />}
                    {pending.options.length > 1 && pending.options.map((_, i) => (
                      <Button key={i} size="sm" active={pending.option === i}
                        onClick={() => update({ pending: { ...pending, option: i, skipped: [] } })}>Option {i + 1}</Button>
                    ))}
                    <div className="contents">
                      {proposal.changes.map((c, i) => {
                        const held = protectedBy(c, locks);
                        return (
                          <Button key={i} size="sm" className="h-6 px-2" disabled={!!held} active={selected.includes(c)}
                            aria-pressed={selected.includes(c)} onClick={() => update({ pending: {
                              ...pending, skipped: pending.skipped.includes(i) ? pending.skipped.filter(n => n !== i) : [...pending.skipped, i],
                            } })}>
                            {held ? "Locked · " : ""}{c.field === "Negative" && "Negative · "}
                            {c.field === "Characters" ? <>
                              {c.before && <s><CharacterTag tag={c.before} /></s>}{c.before && c.after && " → "}
                              {!c.before && "+ "}{c.after && <CharacterTag tag={c.after} />}
                            </> : <>{c.before && <s>{c.before}</s>}{c.after && (c.before ? " → " : "+ ") + c.after}</>}
                          </Button>
                        );
                      })}
                    </div>
                    {proposal.dropped.length > 0 && <p className="text-xs text-muted">Skipped · {proposal.dropped.join(", ")}</p>}
                    {stale && <p>The recipe changed. Dismiss and ask again to use the current recipe.</p>}
                    {!proposal.changes.length && <p className="text-muted">Nothing to change in this option.</p>}
                    <div className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" aria-label="Retry" disabled={busy} onClick={() => retry(turns[turns.length - 1])}>
                        <RotateCcw size={13} />
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => finish(false)}>Dismiss</Button>
                      <Button size="sm" disabled={stale || !selected.length} onClick={() => finish(true)}>Apply changes</Button>
                    </div>
                  </div>
                  </div>
                )}
              </div>
            </div>
            {awayFromBottom && (
              <Button size="sm" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-panel"
                onClick={() => {
                  const el = timeline.current;
                  if (el) el.scrollTop = el.scrollHeight;
                }}>
                <ArrowDown size={14} />Scroll to bottom
              </Button>
            )}
          </div>
          {storageError && <p role="alert">Browser storage unavailable. Changes are only in memory.</p>}
          {error && <p className="max-h-20 overflow-auto text-red-300" role="alert">{error}</p>}
          <form className="rounded-xl border border-line-strong bg-surface p-3 shadow-panel"
            onSubmit={e => { e.preventDefault(); void submit(); }}>
            <input ref={input} aria-label="Message" maxLength={1000} disabled={busy}
              className="mb-3 w-full bg-transparent p-1 focus-visible:shadow-none" value={text}
              onChange={e => update({ text: e.target.value })}
              placeholder={pending ? "Apply or dismiss the proposal first" : form.prompt ? "What should change?" : "Describe an image…"} />
            <div className="flex flex-wrap items-center gap-2">
              {connections?.profiles.some(p => p.provider) ? <ModelSwitch className="flex-1" disabled={busy} />
                : model ? <span className="min-w-0 flex-1 truncate text-xs text-muted">{model.model}</span>
                : <Link className="text-xs text-brand-300" to="/settings?section=llm">Configure LLM</Link>}
              {model?.vision && reference && <Checkbox className="text-xs" checked={include}
                onChange={checked => setAttach({ id: reference, checked })}
                label={"Attach image" + (active ? ` #${activeIndex + 1}` : "")} />}
              <Picker aria-label="Proposals" className="w-24" side="up" value={String(variants)} onChange={v => setVariants(Number(v))}
                options={[1, 2, 3].map(n => ({ value: String(n), label: `${n} draft${n > 1 ? "s" : ""}` }))} />
              <Button type="button" size="sm" aria-label="Queue" pending={queuePending}
                disabled={busy || !!pending || !!blocked} onClick={queue}><Play size={13} />Queue ×{form.count}</Button>
              <Button type="submit" aria-label="Send" size="iconSm" variant="primary" pending={edit.isPending || write.isPending}
                disabled={busy || !!pending || !model || !text.trim()}>
                {edit.isPending || write.isPending ? <Loader2 size={16} className="animate-spin" /> : <ArrowUp size={16} />}
              </Button>
            </div>
            {blocked && <p className="mt-1 text-xs text-muted">{blocked}</p>}
            {status?.configured && !status.ok && <p role="alert" className="text-xs text-red-300">{status.error}</p>}
          </form>
        </section>
        {showRecipe && <ConversationRecipe number={activeIndex + 1} {...recipe}
          count={shots.length} select={select} settings={active ? [active.run.recipe.checkpoint,
            (active.image.width ?? active.run.recipe.width) + " × " + (active.image.height ?? active.run.recipe.height)].join(" · ") : ""}
          image={original ?? active?.image.thumb_url ?? ""} portrait={!!active && (active.image.height ?? 0) > (active.image.width ?? 0)}
          locks={locks} toggle={toggle} />}
      </div>
    </div>
  );
}

/** Time left on a queued batch, ticking: its own component so only it
 * redraws each second. */
/** The user's own recipe edits between model turns, as one line: `live`
 * while still to be logged at the next turn. */
function EditsNote({ edits, live }: { edits: string[]; live?: boolean }) {
  return (
    <p className={cn("flex gap-2 text-xs text-muted", live && "italic")} aria-label={live ? "Your changes so far" : "Your changes"}>
      <PencilLine size={13} className="mt-0.5 shrink-0" />
      <span>You changed · {edits.join(" · ")}</span>
    </p>
  );
}

/** How long a finished batch took, as the batch list says it. */
function BatchTook({ batch }: { batch: Batch }) {
  const { took } = batchProgress(batch.requests);
  return took ? <span className="shrink-0 tabular-nums">{durationWords(took.total)}</span> : null;
}

function BatchClock({ id }: { id: number }) {
  const q = useLiveQueue();
  const leg = q?.legs.find(l => l.id === id);
  return q && leg ? <span className="shrink-0 font-mono tabular-nums text-brand-200">{legWhen(leg, q.paused)}</span> : null;
}
