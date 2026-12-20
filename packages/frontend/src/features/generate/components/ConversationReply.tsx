import { ChevronRight, Sparkles } from "lucide-react";
import type { Turn } from "./conversationState";
import type { Suggestion } from "./conversationLocks";

// Early conversations stored the title and changes together in the reply.
export function unpackReply(turn: Turn) {
  if (turn.changes) return turn;
  const [reply, ...items] = turn.reply.split(/ · (?=(?:Prompt|Characters|Negative): )/);
  const changes: Suggestion[] = [];
  for (const item of items) {
    const match = /^(Prompt|Characters|Negative): (.*?) → (.*)$/.exec(item);
    if (!match) return turn;
    changes.push({
      field: match[1] as Suggestion["field"],
      before: match[2] === "add" ? "" : match[2],
      after: match[3] === "remove" ? "" : match[3],
    });
  }
  return { ...turn, reply, changes };
}

export function ConversationReply({ turn }: { turn: Turn }) {
  const { reply, changes } = unpackReply(turn);
  if (!changes?.length) return reply ? <p className="text-sm text-muted">{reply}</p> : null;
  const counts = [
    [changes.filter(c => !c.before).length, "added"],
    [changes.filter(c => !c.after).length, "removed"],
    [changes.filter(c => c.before && c.after).length, "updated"],
  ].filter(([n]) => n).map(([n, label]) => n + " " + label).join(" · ");
  return (
    <details className="group text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-1">
        <Sparkles size={15} className="shrink-0 text-brand-300" />
        <span>Recipe updated</span>
        <span className="text-xs text-muted">{counts}</span>
        <ChevronRight size={14} className="shrink-0 text-muted group-open:rotate-90" />
      </summary>
      <div className="ml-2 mt-2 space-y-2 border-l border-line pl-4">
        {reply && <p className="text-muted">{reply}</p>}
        {(["Characters", "Prompt", "Negative"] as const).map(field => {
          const items = changes.filter(c => c.field === field);
          return items.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs" key={field}>
              <span className="mr-1 text-muted">{field}</span>
              {items.map((c, i) => (
                <span key={i} className="rounded-md bg-raised px-2 py-1">
                  {c.before && <s className="text-muted">{c.before}</s>}
                  {c.before && c.after && " → "}{c.after}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </details>
  );
}
