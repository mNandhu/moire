import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, MessageSquarePlus, MessagesSquare, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { InlineRename } from "@/components/ui/InlineRename";
import { Tooltip } from "@/components/ui/Tooltip";
import { onModalKeyDown, useModalKeys } from "@/hooks/useModalKeys";
import { cn } from "@/lib/cn";
import { byRecency, threadLabel, type Thread } from "../lib/conversationState";

type ListProps = {
  threads: Thread[];
  busy: boolean;
  open: (thread: Thread) => void;
  start: () => void;
  rename: (thread: Thread, name: string) => void;
  remove: (thread: Thread) => void;
};

/** One conversation's row: opens it, and its menu renames (in place) or
 * deletes it. `touch`: a phone's, taller, its menu always in sight. */
function ThreadRow({ thread, current, busy, touch, open, rename, remove }: {
  thread: Thread; current: boolean; busy: boolean; touch: boolean; open: () => void;
  rename: (name: string) => void; remove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  // Renamed, the name's field goes: back to the button it came from, unless
  // the user has gone on to something else.
  const renamed = useRef(false);
  useEffect(() => {
    if (editing) renamed.current = true;
    else if (renamed.current) {
      renamed.current = false;
      if (document.activeElement === document.body) row.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    }
  }, [editing]);
  const name = threadLabel(thread);
  if (editing) {
    return (
      <InlineRename startEditing onDone={() => setEditing(false)} label="conversation" value={name}
        onCommit={(next) => next && next !== name && rename(next)} iconSize={touch ? 20 : 14}
        className={cn("shrink-0 gap-1 rounded-lg bg-raised pl-3 pr-1", touch ? "h-12 justify-between pr-2 text-base" : "h-9 text-sm")}
        textClassName="truncate text-neutral-100" />
    );
  }
  return (
    <div ref={row} className={cn("group relative flex shrink-0 items-center rounded-lg", current ? "bg-raised" : "hover:bg-raised/60")}>
      <button type="button" disabled={busy} aria-current={current || undefined} onClick={open}
        className={cn("min-w-0 flex-1 truncate rounded-lg pl-3 text-left disabled:cursor-default",
          touch ? "h-12 pr-12 text-base" : "h-9 pr-8 text-sm",
          current ? "text-neutral-100" : touch ? "text-neutral-300" : "text-muted hover:text-neutral-100")}>
        {name}
      </button>
      {!busy && (
        <div className={cn("absolute right-1", !touch && "opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100")}>
          <DropdownMenu portal aria-label={`Options for ${name}`} size={touch ? "md" : "sm"} icon={<Ellipsis size={touch ? 18 : 15} />} items={[
            { label: "Rename", icon: <Pencil size={14} />, onClick: () => setEditing(true) },
            { label: "Delete", variant: "danger", icon: <Trash2 size={14} />, onClick: remove },
          ]} />
        </div>
      )}
    </div>
  );
}

/** Latest turn first; `threads[0]` is the one shown. */
function ThreadRows({ threads, touch = false, busy, open, rename, remove }: Omit<ListProps, "start"> & { touch?: boolean }) {
  return byRecency(threads).map((t) => (
    <ThreadRow key={t.id} thread={t} current={t.id === threads[0].id} busy={busy} touch={touch} open={() => open(t)}
      rename={(name) => rename(t, name)} remove={() => remove(t)} />
  ));
}

function NewConversation({ busy, start, className }: { busy: boolean; start: () => void; className?: string }) {
  return (
    <button type="button" disabled={busy} onClick={start}
      className={cn("flex min-w-0 shrink-0 items-center gap-2 rounded-lg bg-brand-500/15 px-3 text-left font-medium text-brand-100 ring-1 ring-inset ring-brand-500/25 transition-colors hover:bg-brand-500/25 hover:ring-brand-400/40 disabled:opacity-50", className)}>
      <MessageSquarePlus size={15} className="shrink-0 text-brand-300" />
      <span className="truncate">New conversation</span>
    </button>
  );
}

/** Where the list is beside the chat: on a wide screen, and next to the
 * recipe only with room for all three. The recipe takes 38% of the row (`ROW`),
 * so from 62.1rem the chat keeps 22.5rem for its text. */
export const ROW = "[container-type:inline-size]";
const LIST_SHOWN = { alone: "lg:flex", recipe: "lg:[@container_(min-width:62.1rem)]:flex" };
/** What stands in for the list elsewhere. */
export const LIST_HIDES = { alone: "lg:hidden", recipe: "lg:[@container_(min-width:62.1rem)]:hidden" };
/** What only has a use where the list has room. */
export const LIST_SHOWS = { alone: "hidden lg:inline-flex", recipe: "hidden lg:[@container_(min-width:62.1rem)]:inline-flex" };
type Beside = keyof typeof LIST_HIDES;

/** The conversations beside the one shown, where there is room. `folded`, it
 * slides shut and stays mounted, out of reach, to slide open again. */
export function ConversationThreads({ beside, folded, ...list }: ListProps & { beside: Beside; folded: boolean }) {
  return (
    <aside aria-label="Conversation list" aria-hidden={folded || undefined}
      className={cn("hidden shrink-0 justify-end overflow-hidden motion-safe:transition-[width,opacity,visibility] motion-safe:duration-200 motion-safe:ease-out",
        LIST_SHOWN[beside], folded ? "invisible w-0 opacity-0" : "w-56")}>
      <div className="flex w-56 shrink-0 flex-col gap-1 border-r border-line px-3">
        <NewConversation busy={list.busy} start={list.start} className="mb-1.5 h-9 text-sm" />
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"><ThreadRows {...list} /></div>
      </div>
    </aside>
  );
}

/** Opens and shuts the list, from the chat's header: the one beside it, or,
 * without the room for that, one over the page. */
export function ConversationListButton({ folded, setFolded, beside, ...list }: ListProps & {
  folded: boolean; setFolded: (folded: boolean) => void; beside: Beside;
}) {
  const [over, setOver] = useState(false);
  const label = folded ? "Show conversations" : "Hide conversations";
  return (
    <>
      <Tooltip content={label} bubble className={cn("shrink-0", LIST_SHOWS[beside])}>
        <Button size="iconSm" variant="ghost" active={!folded} aria-label={label} aria-expanded={!folded} onClick={() => setFolded(!folded)}><MessagesSquare size={16} /></Button>
      </Tooltip>
      <Tooltip content="Conversations" bubble className={cn("shrink-0", LIST_HIDES[beside])}>
        <Button size="iconSm" variant="ghost" active={over} aria-label="Conversations" aria-haspopup="dialog" aria-expanded={over} onClick={() => setOver(true)}><MessagesSquare size={16} /></Button>
      </Tooltip>
      {over && <ConversationSheet {...list} close={() => setOver(false)} />}
    </>
  );
}

/** The same over the page: a sheet on a phone, a drawer from the left on a
 * wider screen, closed by opening one, the
 * backdrop or Escape. Under the menus and dialogs its rows open (z-50 up). */
export function ConversationSheet({ close, open, start, ...list }: ListProps & { close: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useModalKeys(true, panel, close);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    panel.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest" });
    return () => opener?.focus?.();
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[49] flex animate-fade-in flex-col justify-end bg-black/60 md:items-start" onKeyDown={onModalKeyDown(close)} onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-label="Conversations" tabIndex={-1}
        className="flex max-h-[85dvh] flex-col rounded-t-2xl border-t border-line-strong bg-surface shadow-panel outline-none md:h-full md:max-h-none md:w-80 md:rounded-none md:border-r md:border-t-0 motion-safe:md:animate-drawer-in">
        <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
          <NewConversation busy={list.busy} start={() => { close(); start(); }} className="h-12 flex-1 text-base" />
          <Tooltip bubble content="Close" className="shrink-0">
            <button type="button" aria-label="Close conversations" onClick={close}
              className="flex h-12 w-11 items-center justify-center rounded-lg text-muted hover:bg-raised"><X size={20} /></button>
          </Tooltip>
        </div>
        <div className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <ThreadRows {...list} touch open={t => { close(); open(t); }} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
