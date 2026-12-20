import type { ReactNode } from "react";
import { ChevronRight, RotateCcw, Sparkles, UserRound, Wrench } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { ToolCall } from "@/features/llm/lib/llmApi";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { displayName } from "@/features/characters/lib/character";
import { useCharacterLookup } from "@/features/characters/lib/queries";
import { cn } from "@/lib/cn";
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

/** A character as Manual shows one: face and display name, not the tag. */
export function CharacterTag({ tag }: { tag: string }) {
  const entry = useCharacterLookup().get(tag);
  const { name } = displayName(entry ?? { tag });
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      {entry ? <CharacterAvatar src={entry.thumb_url} face={entry.face} focus={entry.focus} aspect={entry.aspect}
        letter={name} className="h-5 w-5 text-2xs ring-1 ring-line" />
        : <UserRound size={14} className="text-faint" />}
      <span className="font-medium text-neutral-100">{name}</span>
    </span>
  );
}

/** What the model looked up for a reply: one quiet line each, opening on
 * what came back. */
function ToolCalls({ calls }: { calls?: ToolCall[] }) {
  if (!calls?.length) return null;
  return (
    <ul className="space-y-0.5 text-xs text-faint" aria-label="Looked up">
      {calls.map((c, i) => (
        <li key={i}>
          <details className="group">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-2 hover:text-muted">
              <Wrench size={12} className="shrink-0" />
              {c.did}
              {c.got && <ChevronRight size={12} className="shrink-0 group-open:rotate-90" />}
            </summary>
            {c.got && <p className="pl-5 pt-0.5 text-muted">{c.got}</p>}
          </details>
        </li>
      ))}
    </ul>
  );
}

/** The model's words: the sparkle, then what it looked up and what it said. */
export function ModelSays({ calls, reply }: { calls?: ToolCall[]; reply?: string }) {
  if (!calls?.length && !reply) return null;
  return (
    <div className="flex min-w-0 gap-2 text-sm leading-relaxed text-neutral-200">
      <Sparkles size={15} className="mt-0.5 shrink-0 text-brand-300" />
      <div className="min-w-0 flex-1 space-y-1">
        <ToolCalls calls={calls} />
        {reply && <p>{reply}</p>}
      </div>
    </div>
  );
}

export function ConversationReply({ turn, action, library, retry }: {
  turn: Turn;
  action?: ReactNode;
  library?: ReactNode;
  /** Ask the turn's message again. */
  retry?: () => void;
}) {
  const { reply, changes } = unpackReply(turn);
  // An output taken into the recipe is a note; anything else is the model talking.
  const note = turn.recipe && !changes?.length;
  const words = reply && reply !== "Dismissed" ? reply : "";
  const said = note
    ? words && <p className="text-sm text-muted">{words}</p>
    : (words || !!turn.calls?.length) && <ModelSays calls={turn.calls} reply={words} />;
  // Under the response, at its left edge.
  const again = retry && (
    <div className="pl-5">
      <Button size="iconSm" variant="ghost" aria-label="Retry" className="text-muted" onClick={retry}>
        <RotateCcw size={13} />
      </Button>
    </div>
  );
  if (!changes?.length) return said || action || library ? (
    <div className="space-y-2">
      {(said || action) && <div className="flex items-center gap-3">{said}{action}</div>}
      {library}
      {again}
    </div>
  ) : null;
  const counts = [
    [changes.filter(c => !c.before).length, "added"],
    [changes.filter(c => !c.after).length, "removed"],
    [changes.filter(c => c.before && c.after).length, "updated"],
  ].filter(([n]) => n).map(([n, label]) => n + " " + label).join(" · ");
  return (
    <div className="space-y-1">
      {said}
      {library}
      <div className="flex items-start gap-3 pl-6">
        <details className="group min-w-0 flex-1 text-sm">
          <summary className={cn("flex w-fit cursor-pointer list-none items-center gap-2 py-1", turn.dismissed && "text-muted")}>
            <span>{turn.dismissed ? "Suggested" : "Recipe updated"}</span>
            <span className="text-xs text-muted">{counts}{turn.dismissed && " · not applied"}</span>
            <ChevronRight size={14} className="shrink-0 text-muted group-open:rotate-90" />
          </summary>
          <div className="ml-1 mt-1 space-y-2 border-l border-line pl-4">
            {(["Characters", "Prompt", "Negative"] as const).map(field => {
              const items = changes.filter(c => c.field === field);
              return items.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs" key={field}>
                  <span className="mr-1 text-muted">{field}</span>
                  {items.map((c, i) => (
                    <span key={i} className="rounded-md bg-raised px-2 py-1">
                      {c.before && <s className="text-muted">{field === "Characters" ? <CharacterTag tag={c.before} /> : c.before}</s>}
                      {c.before && c.after && " → "}{c.after && (field === "Characters" ? <CharacterTag tag={c.after} /> : c.after)}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        </details>
        {action}
      </div>
      {again}
    </div>
  );
}
