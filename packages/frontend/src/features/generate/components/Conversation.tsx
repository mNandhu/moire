import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, SlidersHorizontal, Play, Plus, Sparkles, Trash2, Ellipsis, Loader2, MessagesSquare } from "lucide-react";
import { Link } from "react-router-dom";
import { ConversationReply, unpackReply } from "./ConversationReply";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { InlineRename } from "@/components/ui/InlineRename";
import { Picker } from "@/components/ui/Picker";
import { errorText } from "@/lib/api";
import { AssistantContext } from "@/features/llm/components/AssistantProvider";
import { useEditPrompt, useFeedback, useLlmStatus, useWritePrompt } from "@/features/llm/lib/llmApi";
import { editContext } from "@/features/llm/lib/promptChanges";
import { type Batch, useConversationBatches } from "../lib/generate";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { shownImages } from "../lib/batches";
import { promptTerms } from "../lib/prompt/promptOutline";
import type { BoardLayer } from "../lib/promptBoard";
import { useLiveQueue } from "../hooks/useLiveQueue";
import { legWhen } from "./QueueFrames";
import { ConversationRecipe, type RecipeProps } from "./ConversationRecipe";
import { ConversationOutput, useOutputUrl } from "./ConversationOutput";
import { applyProposal, protectedBy, writtenProposal, type Proposal } from "./conversationLocks";
import { conversationContext, newThread, readThreads, restore, storageKey, type Thread } from "./conversationState";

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
  const model = status && status.configured && status.ok ? { vision: status.vision, model: status.model } : null;
  const write = useWritePrompt();
  const edit = useEditPrompt();
  const busy = write.isPending || edit.isPending || queuePending;
  const runs = turns.flatMap(t => t.batch ? [t.batch] : []);
  const queries = useConversationBatches(visible ? runs.map(r => r.id) : []);
  const batches = queries.map((q, i) => q.data?.created_at === runs[i].created ? q.data : undefined);
  const groups = batches.map((b, i) => {
    const unique = new Map(shownImages([b]).map(image => [image._id, image]));
    return [...unique.values()].map(image => ({ image, run: runs[i] }));
  });
  const shots = groups.flat();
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
      sampling: form.sampling,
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

  async function submit() {
    if (!model || busy || !text.trim() || pending) return;
    setError("");
    const message = text.trim();
    const jump = /^(?:go back to|restore|use) (?:image )?#(\d+)$/i.exec(message);
    if (jump) {
      const shot = shots[Number(jump[1]) - 1];
      if (!shot) { setError("That image isn’t in this conversation."); return; }
      setForm(restore(shot.run.recipe));
      update({ text: "", ...selection(shot), turns: [
        ...turns, { message, reply: "Restored the recipe from #" + jump[1] },
      ] });
      return;
    }
    const common = {
      text: message, characters: form.characters, checkpoint: form.checkpoint, workflow: form.workflow,
      variants, reference_id: model.vision && include ? reference : undefined,
      conversation: conversationContext(thread, form, feedback.data?.outdated ? undefined : feedback.data?.summary, active?.run.recipe.prompt),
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
          title: v.reason ?? "Suggested changes", dropped: v.dropped ?? [],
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
      if (!options.length) throw new Error("No suggestions returned. Try rephrasing your request.");
      update({
        name: !turns.length && thread.name === "New conversation" ? message.split(/\s+/).slice(0, 6).join(" ") : thread.name,
        text: "", follow: undefined, turns: [...turns, { message, reply: "" }],
        pending: { options, base: form, option: 0, skipped: [] },
      });
    } catch (e) { setError(errorText(e)); }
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
    update({
      pending: undefined,
      turns: turns.map((t, i) => i !== turns.length - 1 ? t : {
        ...t, reply: apply ? proposal.title : "Dismissed", changes: apply ? selected : undefined,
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
                {!turns.length && <p className="py-12 text-center text-muted">
                  {form.prompt ? "Describe a change to your current prompt." : "Describe the image you want to make."}
                </p>}
                {turns.map((turn, i) => {
                  const run = turn.batch;
                  if (!run) return (
                    <div key={i} className="space-y-2">
                      <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-raised px-4 py-2">{turn.message}</p>
                      <ConversationReply turn={turn} />
                    </div>
                  );
                  const j = runs.indexOf(run);
                  const batch = batches[j];
                  const group = groups[j] ?? [];
                  const picked = group.find(s => s.image._id === thread.active)
                    ?? group.find(s => s.image._id === thread.selections?.[run.id]) ?? group[0];
                  const expected = batch?.requests.reduce((n, r) => n + Math.max(r.images ?? 1, r.outputs.length), 0) ?? 0;
                  const arriving = batch?.requests.some(r => r.outputs.some(o => o.arriving));
                  const hidden = batch?.requests.flatMap(r => r.outputs).filter(o => o.hidden).length ?? 0;
                  return (
                    <div key={i} className="space-y-3">
                      <div className="flex items-center gap-2 rounded-lg bg-surface px-3 py-1 text-xs text-muted">
                        {batch?.state === "running" && <Loader2 size={14} className="shrink-0 animate-spin text-brand-300" />}
                        {batch ? <Link className="flex min-w-0 items-center gap-2 hover:text-brand-300" to={`/generations/${run.id}`}>
                          <span className="capitalize">{batch.state === "running" ? "Generating" : batch.state}</span>
                          <span className="shrink-0 tabular-nums">{group.length}/{expected}</span>
                          <span className="truncate">{batch.name}</span>
                        </Link>
                          : queries[j]?.isPending ? "Loading batch…" : "Batch unavailable"}
                        {(batch?.state === "running" || batch?.state === "paused") && <BatchClock id={run.id} />}
                        <Button size="sm" className="ml-auto" variant="ghost" disabled={busy || !!pending}
                          onClick={() => {
                            setForm(restore(run.recipe));
                            if (picked) update(selection(picked));
                          }}>Restore recipe</Button>
                      </div>
                      {picked && (
                        <ConversationOutput key={picked.image._id} image={picked.image} number={shots.indexOf(picked) + 1}
                          vision={!!model?.vision} active={active === picked} select={() => update(selection(picked))}
                          fix={message => { update({ text: message.slice(0, 1000) }); input.current?.focus(); }} />
                      )}
                      {group.length > 1 && (
                        <div className="flex gap-2 overflow-x-auto p-1" role="group" aria-label={`Batch ${run.id} images`}>
                          {group.map(shot => {
                            const n = shots.indexOf(shot) + 1;
                            return (
                              <button key={shot.image._id} aria-label={`Use image #${n}`} aria-pressed={picked === shot}
                                onClick={() => update(selection(shot))}
                                className="relative h-16 w-14 shrink-0 overflow-hidden rounded-lg bg-raised aria-pressed:ring-2 aria-pressed:ring-brand-400">
                                {shot.image.thumb_url && <img loading="lazy" src={shot.image.thumb_url} className="h-full w-full object-cover" alt="" />}
                                <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-2xs text-white">#{n}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {arriving && <p className="text-xs text-muted">Importing outputs…</p>}
                      {hidden > 0 && <p className="text-xs text-muted">{hidden} hidden by the sensitivity filter</p>}
                    </div>
                  );
                })}
                {proposal && pending && (
                  <div className="flex flex-wrap items-center gap-2 py-1">
                    <Sparkles size={14} className="shrink-0 text-brand-300" />
                    {proposal.title && <h2 className="text-xs font-medium">{proposal.title}</h2>}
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
                            {held ? "Locked · " : ""}{c.field !== "Prompt" && c.field + " · "}
                            {c.before && <s>{c.before}</s>}{c.after && (c.before ? " → " : "+ ") + c.after}
                          </Button>
                        );
                      })}
                    </div>
                    {proposal.dropped.length > 0 && <p className="text-xs text-muted">Skipped · {proposal.dropped.join(", ")}</p>}
                    {stale && <p>The recipe changed. Dismiss and ask again to use the current recipe.</p>}
                    {!proposal.changes.length && <p>No applicable changes.</p>}
                    <div className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => finish(false)}>Dismiss</Button>
                      <Button size="sm" disabled={stale || !selected.length} onClick={() => finish(true)}>Apply changes</Button>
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
              {model ? <span className="min-w-0 flex-1 truncate text-xs text-muted">{model.model}</span>
                : <Link className="text-xs text-brand-300" to="/settings?section=llm">Configure LLM</Link>}
              {model?.vision && reference && <Checkbox className="text-xs" checked={include}
                onChange={checked => setAttach({ id: reference, checked })}
                label={"Attach image" + (active ? ` #${activeIndex + 1}` : "")} />}
              <Picker aria-label="Proposals" className="w-24" side="up" value={String(variants)} onChange={v => setVariants(Number(v))}
                options={[1, 2, 3].map(n => ({ value: String(n), label: `${n} draft${n > 1 ? "s" : ""}` }))} />
              <Button type="button" size="sm" aria-label="Queue" pending={queuePending}
                disabled={busy || !!pending || !!blocked} onClick={queue}><Play size={13} />Queue ×{form.count}</Button>
              <Button type="submit" aria-label="Send" size="iconSm" variant="primary" pending={edit.isPending || write.isPending}
                disabled={busy || !!pending || !model || !text.trim()}><ArrowUp size={16} /></Button>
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
function BatchClock({ id }: { id: number }) {
  const q = useLiveQueue();
  const leg = q?.legs.find(l => l.id === id);
  return q && leg ? <span className="shrink-0 font-mono tabular-nums text-brand-200">{legWhen(leg, q.paused)}</span> : null;
}
