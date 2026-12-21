import { useState } from "react";
import { Ellipsis, MessageSquarePlus, MessagesSquare, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { InlineRename } from "@/components/ui/InlineRename";
import { Picker } from "@/components/ui/Picker";
import { cn } from "@/lib/cn";
import { byRecency, type Thread } from "./conversationState";

type Props = { threads: Thread[]; busy: boolean; open: (thread: Thread) => void };

/** One conversation's row: opens it, and its menu renames (in place) or
 * deletes it. */
function ThreadRow({ thread, current, busy, open, rename, remove }: {
  thread: Thread; current: boolean; busy: boolean; open: () => void;
  rename: (name: string) => void; remove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <InlineRename startEditing onDone={() => setEditing(false)} label="conversation" value={thread.name}
        onCommit={(name) => name && rename(name)}
        className="h-9 shrink-0 gap-1 rounded-lg bg-raised pl-3 pr-1 text-sm" textClassName="truncate text-neutral-100" />
    );
  }
  return (
    <div className={cn("group relative flex shrink-0 items-center rounded-lg", current ? "bg-raised" : "hover:bg-raised/60")}>
      <button type="button" disabled={busy} aria-current={current || undefined} onClick={open}
        className={cn("h-9 min-w-0 flex-1 truncate rounded-lg pl-3 pr-8 text-left text-sm disabled:cursor-default",
          current ? "text-neutral-100" : "text-muted hover:text-neutral-100")}>
        {thread.name}
      </button>
      {!busy && (
        <div className="absolute right-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          <DropdownMenu portal aria-label={`Options for ${thread.name}`} size="sm" icon={<Ellipsis size={15} />} items={[
            { label: "Rename", icon: <Pencil size={14} />, onClick: () => setEditing(true) },
            { label: "Delete", variant: "danger", icon: <Trash2 size={14} />, onClick: remove },
          ]} />
        </div>
      )}
    </div>
  );
}

/** The conversations, latest turn first (`threads[0]` is the one shown),
 * beside it on a wide screen; each with its menu to rename or delete it. */
export function ConversationThreads({ threads, busy, open, start, rename, remove }: Props & {
  start: () => void;
  rename: (thread: Thread, name: string) => void;
  remove: (thread: Thread) => void;
}) {
  return (
    <aside aria-label="Conversation list" className="hidden w-48 shrink-0 flex-col gap-1 overflow-y-auto border-r border-line px-3 lg:flex">
      <button type="button" disabled={busy} onClick={start}
        className="mb-1.5 flex h-9 shrink-0 items-center gap-2 rounded-lg bg-brand-500/15 px-3 text-left text-sm font-medium text-brand-100 ring-1 ring-inset ring-brand-500/25 transition-colors hover:bg-brand-500/25 hover:ring-brand-400/40 disabled:opacity-50">
        <MessageSquarePlus size={15} className="shrink-0 text-brand-300" />
        New conversation
      </button>
      {byRecency(threads).map((t) => (
        <ThreadRow key={t.id} thread={t} current={t.id === threads[0].id} busy={busy} open={() => open(t)}
          rename={(name) => rename(t, name)} remove={() => remove(t)} />
      ))}
    </aside>
  );
}

/** The same as a menu, on a narrow screen. */
export function ConversationThreadPicker({ threads, busy, open }: Props) {
  return (
    <div className="shrink-0 lg:hidden">
      <Picker aria-label="Conversations" value={String(threads[0].id)} disabled={busy}
        options={byRecency(threads).map(t => ({ value: String(t.id), label: t.name }))}
        onChange={id => { const t = threads.find(t => String(t.id) === id); if (t) open(t); }}
        trigger={() => <span className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised"><MessagesSquare size={16} /></span>} />
    </div>
  );
}
