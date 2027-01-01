import { useRef, useState, type ReactNode } from "react";
import { CircleAlert, ListChecks, Loader2, PencilLine, RotateCcw, Sparkles, UserRound, Wrench } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Tooltip } from "@/components/ui/Tooltip";
import type { LiveCall } from "@/features/llm/lib/llmApi";
import { weightChange } from "@/features/llm/lib/promptChanges";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { displayName } from "@/features/characters/lib/character";
import { useCharacterLookup } from "@/features/characters/lib/queries";
import { Disclosure } from "@/components/ui/Disclosure";
import { cn } from "@/lib/cn";
import type { Turn } from "../lib/conversationState";

/** A character as Manual shows one: face and display name, not the tag.
 * `removed`: on its way out. Struck here, since a line through the parent
 * doesn't reach into an inline-flex box. */
export function CharacterTag({ tag, removed }: { tag: string; removed?: boolean }) {
  const entry = useCharacterLookup().get(tag);
  const { name } = displayName(entry ?? { tag });
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      {entry ? <CharacterAvatar src={entry.thumb_url} face={entry.face} focus={entry.focus} aspect={entry.aspect}
        letter={name} className={cn("h-5 w-5 text-2xs ring-1 ring-line", removed && "opacity-50 grayscale")} />
        : <UserRound size={14} className="text-faint" />}
      {removed ? <s className="font-medium text-muted">{name}</s> : <span className="font-medium text-neutral-100">{name}</span>}
    </span>
  );
}

/** What the model looked up for a reply: one quiet line each, opening on
 * what came back; one still on its way spins, one that failed says so.
 * Several drafts looking things up at once each name their option. */
export function ToolCalls({ calls }: { calls?: LiveCall[] }) {
  if (!calls?.length) return null;
  const drafts = new Set(calls.map(c => c.draft ?? 0)).size > 1;
  return (
    <ul className="space-y-0.5 text-xs text-faint" aria-label="Looked up">
      {calls.map((c, i) => (
        <li key={c.id ?? i}>
          {c.got && !c.failed ? (
            <Disclosure size={12} headingClassName="gap-2 hover:text-muted" heading={<>
              <Wrench size={12} className="shrink-0" />
              <span>{drafts && `Option ${(c.draft ?? 0) + 1} · `}{c.did}</span>
            </>}>
              <p className="pl-5 pt-0.5 text-muted">{c.got}</p>
            </Disclosure>
          ) : (
            <span className="flex w-fit items-center gap-2">
              {c.failed ? <CircleAlert size={12} className="shrink-0 text-amber-300" />
                : c.got === undefined ? <Loader2 size={12} className="shrink-0 animate-spin" />
                : <Wrench size={12} className="shrink-0" />}
              {drafts && `Option ${(c.draft ?? 0) + 1} · `}{c.did}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The model's words: the sparkle, then what it looked up and what it said. */
export function ModelSays({ calls, reply }: { calls?: LiveCall[]; reply?: string }) {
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

/** What the server's checks said of an edit: a debugging aid, behind a button. */
export function EditDiagnostics({ lines }: { lines?: string[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  if (!lines?.length) return null;
  return (
    <>
      <Tooltip content="Edit diagnostics" bubble>
        <Button ref={anchor} size="iconSm" variant="ghost" className="text-muted" aria-label="Edit diagnostics" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <ListChecks size={14} />
        </Button>
      </Tooltip>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Edit diagnostics" className="max-h-72 w-80 overflow-y-auto p-3">
        <ul className="space-y-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">
          {lines.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </Popover>
    </>
  );
}

export function ConversationReply({ turn, action, library, advice, retry }: {
  turn: Turn;
  /** The checkpoints compared for the answer, under its words. */
  advice?: ReactNode;
  action?: ReactNode;
  library?: ReactNode;
  /** Ask the turn's message again. */
  retry?: () => void;
}) {
  const { reply: words, changes } = turn;
  // An output taken into the recipe is a note; anything else is the model talking.
  const note = turn.recipe && !changes?.length;
  const said = note
    ? words && <p className="text-sm text-muted">{words}</p>
    : (words || !!turn.calls?.length) && <ModelSays calls={turn.calls} reply={words} />;
  // Under the response, at its left edge.
  const foot = (retry || !!turn.diagnostics?.length) && (
    <div className="flex items-center pl-5">
      {retry && <Button size="iconSm" variant="ghost" aria-label="Retry" className="text-muted" onClick={retry}>
        <RotateCcw size={13} />
      </Button>}
      <EditDiagnostics lines={turn.diagnostics} />
    </div>
  );
  if (!changes?.length) return said || action || library || advice ? (
    <div className="space-y-2">
      {(said || action) && <div className="flex items-center gap-3">{said}{action}</div>}
      {advice}
      {library}
      {foot}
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
      {advice && <div className="py-1">{advice}</div>}
      {library}
      <div data-changes className="flex items-start gap-3 pl-6">
        <Disclosure className="min-w-0 flex-1 text-sm" chevron="text-muted" headingClassName={cn("gap-2 py-1", turn.dismissed && "text-muted")} heading={<>
          <span>{turn.dismissed ? "Suggested" : "Recipe updated"}</span>
          <span className="text-xs text-muted">{counts}{turn.dismissed && (turn.revised ? " · refined" : " · not applied")}</span>
        </>}>
          <div className="ml-1 mt-1 space-y-2 border-l border-line pl-4">
            {(["Characters", "Prompt", "Negative"] as const).map(field => {
              const items = changes.filter(c => c.field === field);
              return items.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs" key={field}>
                  <span className="mr-1 text-muted">{field}</span>
                  {items.map((c, i) => (
                    <span key={i} className="rounded-md bg-raised px-2 py-1">
                      {(field !== "Characters" && weightChange(c)) || <>
                        {c.before && (field === "Characters" ? <>{!c.after && "− "}<CharacterTag tag={c.before} removed /></> : <s className="text-muted">{c.before}</s>)}
                        {c.before && c.after && " → "}{c.after && (field === "Characters" ? <CharacterTag tag={c.after} /> : c.after)}
                      </>}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        </Disclosure>
        {action}
      </div>
      {foot}
    </div>
  );
}

/** The user's own recipe edits between model turns, as one line: `live`
 * while still to be logged at the next turn. */
export function EditsNote({ edits, live }: { edits: string[]; live?: boolean }) {
  return (
    <p className={cn("flex gap-2 text-xs text-muted", live && "italic")} aria-label={live ? "Your changes so far" : "Your changes"}>
      <PencilLine size={13} className="mt-0.5 shrink-0" />
      <span>You changed · {edits.join(" · ")}</span>
    </p>
  );
}
