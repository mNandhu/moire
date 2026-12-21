import { useState, type RefObject } from "react";
import { ArrowUp, Play, Square } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import { useLlmConnection, useLlmStatus } from "@/features/llm/lib/llmApi";
import { modelState, sendBlock } from "@/features/llm/lib/llmState";
import { ModelSwitch } from "@/features/llm/components/ModelSwitch";

/** The message box and what goes with a message: the model, the image to
 * attach, how many drafts, then Queue and Send. */
export function ConversationComposer({
  compact, input, text, setText, send, stop, model, waiting, sending, busy, hasPrompt, attach, variants, setVariants, queue,
}: {
  compact?: boolean;
  input: RefObject<HTMLTextAreaElement>;
  text: string;
  setText: (text: string) => void;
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
  variants: number;
  setVariants: (n: number) => void;
  /** `warn`: queueable, but worth a word first (no negative prompt). */
  queue: { run: () => void; count: number; pending: boolean; blocked: string | null; warn?: string };
}) {
  const statusQuery = useLlmStatus();
  const [focused, setFocused] = useState(false);
  const small = compact && !focused;
  const state = modelState(statusQuery);
  const blocked = model ? null : sendBlock(state);
  const { data: connections } = useLlmConnection();
  return (
    <form className={cn("shrink-0 rounded-xl border border-line-strong bg-surface shadow-panel",
        small ? "flex items-center gap-2 p-2" : "p-3")}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      onSubmit={e => { e.preventDefault(); send(); }}>
      <AutoTextarea ref={input} onFocus={() => setFocused(true)} aria-label="Message" maxLength={1000} disabled={busy}
        className={cn("block min-w-0 w-full bg-transparent p-1 focus-visible:shadow-none", small ? "max-h-7" : "mb-3")} value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          // Enter sends, Shift+Enter adds a line (not while an IME composes).
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          send();
        }}
        placeholder={waiting ? "Refine the suggestion…" : hasPrompt ? "What should change?" : "Describe an image…"} />
      <div className="flex flex-wrap items-center gap-2">
        <div className={small ? "hidden" : "contents"}>
        {connections?.profiles.some(p => p.provider) ? <ModelSwitch className="flex-[1_1_8rem]" disabled={busy} />
          : model ? <span className="min-w-0 flex-1 truncate text-xs text-muted">{model.model}</span>
          : <Link className="text-xs text-brand-300" to="/settings?section=llm">Configure LLM</Link>}
        {attach && <Checkbox className="text-xs" checked={attach.checked} onChange={attach.set}
          label={"Attach image" + (attach.number ? ` #${attach.number}` : "")} />}
        <Picker aria-label="Drafts" className="w-24" side="up" value={String(variants)} onChange={v => setVariants(Number(v))}
          options={[1, 2, 3].map(n => ({ value: String(n), label: `${n} draft${n > 1 ? "s" : ""}` }))} />
        <Tooltip content={queue.blocked ?? queue.warn}>
          <Button type="button" size="sm" aria-label="Queue" pending={queue.pending}
            disabled={busy || waiting || !!queue.blocked} onClick={queue.run}><Play size={13} />Queue ×{queue.count}
            {queue.warn && !queue.blocked && <span aria-hidden className="size-1.5 rounded-full bg-amber-400" />}</Button>
        </Tooltip>
        </div>
        {sending && stop ? (
          <Button type="button" aria-label="Stop" size="iconSm" variant="primary" onClick={stop}>
            <Square size={12} fill="currentColor" />
          </Button>
        ) : (
          <Tooltip content={blocked}>
            <Button type="submit" aria-label="Send" size="iconSm" variant="primary" pending={sending}
              disabled={busy || !model || !text.trim()}><ArrowUp size={16} /></Button>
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
