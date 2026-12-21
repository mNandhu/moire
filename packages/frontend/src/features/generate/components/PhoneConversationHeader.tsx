import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis, Plus } from "lucide-react";
import { MoireMark } from "@/components/ui/Logo";
import { InlineRename } from "@/components/ui/InlineRename";
import { Picker } from "@/components/ui/Picker";
import { SensitivityControl } from "@/features/tags/components/SensitivityControl";
import { cn } from "@/lib/cn";
import { byRecency, type Thread } from "./conversationState";

export function PhoneConversationHeader({ nav, away, recipe, select, tools, status, thread, threads, busy, open, start, rename, remove }: {
  nav?: (() => void) | null;
  away: boolean; recipe: boolean; select: (view: "chat" | "recipe") => void;
  tools: ReactNode; status: ReactNode; thread: Thread; threads: Thread[]; busy: boolean;
  open: (thread: Thread) => void; start: () => void; rename: (name: string) => void; remove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!away) setExpanded(false); }, [away]);
  const compact = away && !expanded && !editing;
  const tabs = (
    <div role="group" aria-label="View" className={cn("flex shrink-0", compact && "rounded-xl border border-line bg-surface p-0.5")}>
      {(["chat", "recipe"] as const).map(view => {
        const active = recipe === (view === "recipe");
        return <button key={view} type="button" aria-pressed={active} onClick={() => select(view)}
          className={cn("px-2 text-sm font-medium", compact ? "h-8 rounded-lg" : "h-10 border-b-2",
            compact ? active ? "bg-brand-500/20 text-brand-100" : "text-muted"
              : active ? "border-brand-400 text-brand-200" : "border-transparent text-muted")}>
          {view === "chat" ? "Chat" : "Recipe"}
        </button>;
      })}
    </div>
  );
  return (
    <header data-top-band className={cn("-mx-3 mb-2 shrink-0 border-b border-line bg-canvas/40 px-3 motion-safe:transition-[height] motion-safe:duration-150", compact ? "h-[49px]" : "h-[85px]")}>
      <div className={cn("items-center gap-2", compact ? "grid min-h-12 grid-cols-[1fr_auto_1fr]" : "flex min-h-11")}>
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {nav && <button type="button" aria-label="Open navigation" onClick={nav} className="shrink-0 py-2 pr-1"><MoireMark size={22} /></button>}
          {editing ? <InlineRename startEditing label="conversation" value={thread.name} onCommit={name => name && rename(name)}
            onDone={() => setEditing(false)} /> :
            <Picker aria-label="Conversation menu" className="min-w-0" portal disabled={busy} value={String(thread.id)}
              options={[{ value: "rename", label: "Rename conversation" }, { value: "delete", label: "Delete conversation" },
                ...byRecency(threads).map(t => ({ value: String(t.id), label: t.name }))]}
              onChange={id => {
                if (id === "rename") setEditing(true);
                else if (id === "delete") remove();
                else {
                  const target = threads.find(t => String(t.id) === id);
                  if (target) open(target);
                }
              }}
              trigger={() => <span className="flex h-10 items-center gap-1 font-semibold"><span className="truncate">{thread.name}</span><ChevronDown size={14} className="shrink-0" /></span>} />}
        </div>
        {compact ? <>{tabs}<div className="flex items-center justify-end gap-1">{status}
          <button type="button" aria-label="Show generation controls" className="p-2" onClick={() => setExpanded(true)}><Ellipsis size={18} /></button>
        </div></> : <>
          <button type="button" aria-label="New conversation" disabled={busy} className="p-2" onClick={start}><Plus size={18} /></button>
          <SensitivityControl />
        </>}
      </div>
      {!compact && <div className="flex items-center gap-1">{tabs}<div className="flex-1" />{tools}</div>}
    </header>
  );
}
