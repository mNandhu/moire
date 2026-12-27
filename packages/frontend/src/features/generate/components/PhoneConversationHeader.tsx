import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Ellipsis, MessagesSquare, Plus } from "lucide-react";
import { MoireMark } from "@/components/ui/Logo";
import { Tooltip } from "@/components/ui/Tooltip";
import { SensitivityControl } from "@/features/tags/components/SensitivityControl";
import { cn } from "@/lib/cn";
import { ConversationSheet } from "./ConversationThreads";
import { threadLabel, type Thread } from "../lib/conversationState";

const ICON = "flex size-10 items-center justify-center rounded-lg";

export function PhoneConversationHeader({ nav, away, recipe, select, modes, tools, status, threads, busy, open, start, rename, remove }: {
  nav?: (() => void) | null;
  away: boolean; recipe: boolean; select: (view: "chat" | "recipe") => void;
  modes: ReactNode; tools: ReactNode; status: ReactNode; threads: Thread[]; busy: boolean;
  open: (thread: Thread) => void; start: () => void; rename: (thread: Thread, name: string) => void; remove: (thread: Thread) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [listed, setListed] = useState(false);
  const name = threadLabel(threads[0]);
  useEffect(() => { if (!away) setExpanded(false); }, [away]);
  const compact = away && !expanded;
  const tabs = (
    <div role="group" aria-label="View" className={cn("flex shrink-0", compact && "rounded-xl border border-line bg-surface p-0.5")}>
      {(["chat", "recipe"] as const).map(view => {
        const active = recipe === (view === "recipe");
        return <button key={view} type="button" aria-pressed={active} onClick={() => select(view)}
          className={cn("px-2 text-sm font-medium max-[359px]:px-1", compact ? "h-8 rounded-lg" : "h-10 border-b-2",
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
          {nav && <Tooltip bubble content="Navigation" className="-ml-2 shrink-0 md:hidden">
            <button type="button" aria-label="Open navigation" onClick={nav} className={ICON}><MoireMark size={22} /></button>
          </Tooltip>}
          {/* Beside the tabs there is no room for a name anyone could read. */}
          <Tooltip bubble content={compact ? "Conversations" : undefined} className="min-w-0">
            <button type="button" aria-label={`Conversations: ${name}`} aria-haspopup="dialog" aria-expanded={listed} onClick={() => setListed(true)}
              className={compact ? cn(ICON, "shrink-0") : "flex h-10 min-w-0 items-center gap-2 rounded-lg pr-1 font-semibold"}>
              <MessagesSquare size={18} className="shrink-0 text-brand-300" />
              {!compact && <><span className="truncate">{name}</span><ChevronDown size={14} className="shrink-0 text-muted" /></>}
            </button>
          </Tooltip>
        </div>
        {compact ? <>{tabs}<div className="flex items-center justify-end gap-1">{status}
          <Tooltip bubble content="Generation controls">
            <button type="button" aria-label="Show generation controls" className={ICON} onClick={() => setExpanded(true)}><Ellipsis size={18} /></button>
          </Tooltip>
        </div></> : <>
          <Tooltip bubble content="New conversation" className="shrink-0">
            <button type="button" aria-label="New conversation" disabled={busy} className={ICON} onClick={start}><Plus size={18} /></button>
          </Tooltip>
          <SensitivityControl />
        </>}
      </div>
      {!compact && <div className="flex items-center gap-1 pl-1">{modes}{tabs}<div className="flex-1" />{tools}</div>}
      {listed && <ConversationSheet threads={threads} busy={busy} close={() => setListed(false)}
        open={open} start={start} rename={rename} remove={remove} />}
    </header>
  );
}
