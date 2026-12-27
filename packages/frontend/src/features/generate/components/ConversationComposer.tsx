import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, Brain, ChevronUp, Play, Square, X } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Checkbox } from "@/components/ui/Checkbox";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import { useLlmConnection, useLlmStatus } from "@/features/llm/lib/llmApi";
import type { MemoryPreview } from "@/features/llm/lib/memoryApi";
import { modelState, sendBlock } from "@/features/llm/lib/llmState";
import { AddImage, StagedImages } from "./ConversationAttachment";
import { pastedImage, type Attachment, type Given } from "../lib/pictures";
import { useThreadText } from "../hooks/useThreads";
import type { ThreadSession } from "../lib/threadSession";
import { Popover } from "@/components/ui/Popover";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { SentWith } from "./SentWith";
import { ModelSwitch } from "@/features/llm/components/ModelSwitch";

/** The message box and what goes with a message: the model, the image to
 * attach, how many drafts, then Queue and Send. */
export function ConversationComposer({
  compact, input, session, thread, send, stop, model, waiting, sending, busy, hasPrompt, attach, image, privateTurn, setPrivateTurn, memoryPreview, memoryPreviewKey, variants, setVariants, queue, experiment,
}: {
  compact?: boolean;
  input: RefObject<HTMLTextAreaElement>;
  /** Holds the message typed in the thread shown (`thread`, its id). */
  session: ThreadSession;
  thread: number;
  send: () => void;
  /** Stops the answer on its way: Send turns into it while sending. */
  stop?: () => void;
  model: { model: string } | null;
  /** A proposal waits: a message refines it; Queue waits for it. */
  waiting: boolean;
  sending: boolean;
  busy: boolean;
  hasPrompt: boolean;
  /** The image a message would carry, `number` its place in the
   * conversation (else a library or Remix image). */
  attach?: { checked: boolean; number?: number; set: (checked: boolean) => void };
  /** The images added by hand, in place of that one: `block`, why the model
   * can't be shown them. */
  image: {
    thread: string; staged?: Attachment[]; block: "vision" | "sharing" | null; pending: boolean;
    add: (given: Given) => void; remove: (a: Attachment) => void;
  };
  privateTurn?: boolean;
  setPrivateTurn?: (value: boolean) => void;
  memoryPreview?: (text: string) => Promise<MemoryPreview>;
  /** Changes with whatever else than the message decides what is sent. */
  memoryPreviewKey?: string;
  variants: number;
  setVariants: (n: number) => void;
  /** `warn`: queueable, but worth a word first (no negative prompt). */
  queue: { run: () => void; count: number; pending: boolean; blocked: string | null; warn?: string };
  /** What the menu beside Queue opens, over the message box: the message
   * is its goal, and can be typed meanwhile. */
  experiment?: (close: () => void, goal: string) => ReactNode;
}) {
  const text = useThreadText(session);
  const [trying, setTrying] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLFormElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const memory = useRef<HTMLDivElement>(null);
  const touch = useMediaQuery(TOUCH);
  const closePanel = () => {
    // Back to the button, unless the press that closed it went elsewhere.
    if (panel.current?.contains(document.activeElement)) more.current?.focus();
    setTrying(false);
  };
  const statusQuery = useLlmStatus();
  const [preview, setPreview] = useState<{ key?: string; sent?: MemoryPreview }>();
  const [focused, setFocused] = useState(false);
  const small = compact && !focused && !trying && !image.staged;
  const state = modelState(statusQuery);
  const checking = state.kind === "checking";
  const blocked = model && !checking ? null : sendBlock(state);
  // The box is off while an answer comes: back to it after, if it was there
  // that it was sent from. Not under a finger, where the keyboard would open.
  const back = useRef(false);
  const submit = () => {
    if (checking) return;
    back.current = !touch && !!box.current?.contains(document.activeElement);
    send();
  };
  useEffect(() => {
    if (busy || !back.current) return;
    back.current = false;
    if (document.activeElement === document.body) input.current?.focus({ preventScroll: true });
  }, [busy, input]);
  const { data: connections } = useLlmConnection();
  // Another connection may run a model of the same name, elsewhere.
  const previewKey = `${connections?.active ?? ""} ${memoryPreviewKey ?? ""} ${text}`;
  const currentPreview = preview?.key === previewKey ? preview : undefined;
  const keyNow = useRef(previewKey);
  useEffect(() => { keyNow.current = previewKey; });
  const seePreview = async () => {
    const sent = await memoryPreview!(text).catch(() => undefined);
    // Asked before the message (or where it goes) changed: of no use now.
    if (keyNow.current === previewKey) setPreview({ key: previewKey, sent });
  };
  return (
    <form ref={box} className={cn("shrink-0 rounded-xl border border-line-strong bg-surface shadow-panel",
        small ? "flex items-center gap-2 p-2" : "p-3")}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      onPaste={e => {
        const given = pastedImage(e.clipboardData);
        if (!given) return;
        e.preventDefault();
        image.add(given);
      }}
      onSubmit={e => { e.preventDefault(); submit(); }}>
      {image.staged && <StagedImages thread={image.thread} attachments={image.staged} block={image.block} disabled={busy} remove={image.remove} />}
      <div className={cn("relative min-w-0", small && "flex-1")}>
        <AutoTextarea ref={input} onFocus={() => setFocused(true)} aria-label="Message" maxLength={1000} disabled={busy}
          className={cn("block min-w-0 w-full bg-transparent p-1 focus-visible:shadow-none", (setPrivateTurn || memoryPreview) && (privateTurn ? "pr-28" : "pr-10"), small ? "max-h-7" : "mb-3")} value={text}
          onChange={e => session.update(thread, { text: e.target.value })}
          onKeyDown={e => {
            // Enter sends, Shift+Enter adds a line (not while an IME composes).
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
          placeholder={privateTurn ? "Private message" : waiting ? "Refine the suggestion…" : hasPrompt ? "What should change?" : "Describe an image…"} />
        {!busy && (setPrivateTurn || memoryPreview) && <div ref={memory} className="absolute right-0 top-0 flex items-center">
          {privateTurn && setPrivateTurn && <button type="button" aria-label="Turn off private" onClick={() => { setPrivateTurn(false); input.current?.focus(); }}
            className="inline-flex h-7 items-center gap-1 rounded px-1 text-xs text-brand-300 hover:text-brand-200 max-md:h-9">Private<X size={13} /></button>}
          <DropdownMenu size="sm" variant="link"
            aria-label={privateTurn ? "Memory options (private turn)" : "Memory options"}
            icon={<Brain size={16} className={privateTurn ? "text-brand-300" : "text-muted"} />}
            items={[
              ...(setPrivateTurn ? [{ label: privateTurn ? "Turn off private turn" : "Use private turn",
                onClick: () => setPrivateTurn(!privateTurn) }] : []),
              ...(memoryPreview ? [{ label: "See what gets sent",
                onClick: () => void seePreview() }] : []),
            ]} />
          <Popover anchor={memory} open={!!currentPreview} onClose={() => setPreview(undefined)} label="Sent with your message" above end takeFocus className="w-80 p-3">
            {currentPreview && <SentWith sent={currentPreview.sent} model={model?.model} close={() => setPreview(undefined)} />}
          </Popover>
        </div>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className={small ? "hidden" : "contents"}>
        {connections?.profiles.some(p => p.provider) ? <ModelSwitch className="flex-[1_1_8rem]" disabled={busy} checking={checking} />
          : model ? <span className="min-w-0 flex-1 truncate text-xs text-muted">{model.model}</span>
          : state.kind === "unset" && <Link className="text-xs text-brand-300" to="/settings?section=llm">Configure LLM</Link>}
        <span className="inline-flex items-center gap-1">
          {attach && !image.staged && <Checkbox className="text-xs" checked={attach.checked} onChange={attach.set}
            label={"Attach image" + (attach.number ? ` #${attach.number}` : "")} />}
          <AddImage add={files => image.add({ files })} pending={image.pending} disabled={busy} />
        </span>
        <Picker aria-label="Drafts" current={String(variants)} className="w-24" side="up" value={String(variants)} onChange={v => setVariants(Number(v))}
          options={[1, 2, 3].map(n => ({ value: String(n), label: `${n} draft${n > 1 ? "s" : ""}` }))} />
        <span className="inline-flex">
        <Tooltip content={waiting ? "Apply or dismiss the suggestion first" : queue.blocked ?? queue.warn}>
          <Button type="button" size="sm" aria-label="Queue" pending={queue.pending} className={experiment && "rounded-r-none"}
            disabled={busy || waiting || !!queue.blocked} onClick={queue.run}><Play size={13} />Queue ×{queue.count}
            {queue.warn && !queue.blocked && !waiting && <span aria-hidden className="size-1.5 rounded-full bg-amber-400" />}</Button>
        </Tooltip>
        {experiment && <Tooltip bubble content={trying ? undefined : "Experiment"}>
          <Button ref={more} type="button" size="sm" aria-label="Experiment" aria-haspopup="dialog" aria-expanded={trying} active={trying}
            className={cn("-ml-px rounded-l-none px-0", touch ? "w-10" : "w-7")} onClick={() => setTrying(v => !v)}>
            <ChevronUp size={14} className={cn("transition-transform", trying && "rotate-180")} />
          </Button>
        </Tooltip>}
        {experiment && <Popover anchor={box} open={trying} onClose={closePanel} label="Experiment" above end takeFocus className="w-80">
          <div ref={panel}>{experiment(closePanel, text)}</div>
        </Popover>}
        </span>
        </div>
        {sending && stop ? (
          <Button type="button" aria-label="Stop" className="ml-auto" size="iconSm" variant="primary" onClick={stop}>
            <Square size={12} fill="currentColor" />
          </Button>
        ) : (
          <Tooltip content={blocked} className="ml-auto">
            <Button type="submit" aria-label="Send" size="iconSm" variant="primary" pending={sending}
              disabled={busy || checking || !model || !text.trim() || image.pending || !!image.block}><ArrowUp size={16} /></Button>
          </Tooltip>
        )}
      </div>
      {!small && (state.kind === "unreachable" || state.kind === "unknown") && (
        <p role="alert" className="mt-2 flex items-center gap-2 text-xs text-red-300">
          {state.kind === "unreachable" ? state.error : "Couldn't check the model."}
          <Button type="button" variant="ghost" size="sm" pending={statusQuery.isFetching}
            onClick={() => void statusQuery.refetch()}>Retry</Button>
        </p>
      )}
    </form>
  );
}
