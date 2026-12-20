import { MessagesSquare, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Picker } from "@/components/ui/Picker";
import type { Thread } from "./conversationState";

type Props = { threads: Thread[]; busy: boolean; open: (thread: Thread) => void };

/** The conversations, most recently used first, beside the one shown on a
 * wide screen. */
export function ConversationThreads({ threads, busy, open, start }: Props & { start: () => void }) {
  return (
    <aside className="hidden w-48 shrink-0 flex-col overflow-y-auto gap-2 border-r border-line px-3 lg:flex">
      <Button className="shrink-0" disabled={busy} onClick={start}><Plus size={15} />New conversation</Button>
      {threads.map((t, i) => (
        <Button key={t.id} variant="ghost" active={i === 0} disabled={busy} className="shrink-0 justify-start" onClick={() => open(t)}>
          <span className="truncate">{t.name}</span>
        </Button>
      ))}
    </aside>
  );
}

/** The same as a menu, on a narrow screen. */
export function ConversationThreadPicker({ threads, busy, open }: Props) {
  return (
    <div className="shrink-0 lg:hidden">
      <Picker aria-label="Conversations" value={String(threads[0].id)} disabled={busy}
        options={threads.map(t => ({ value: String(t.id), label: t.name }))}
        onChange={id => { const t = threads.find(t => String(t.id) === id); if (t) open(t); }}
        trigger={() => <span className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised"><MessagesSquare size={16} /></span>} />
    </div>
  );
}
