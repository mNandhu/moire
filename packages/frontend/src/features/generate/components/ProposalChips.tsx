import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { weightChange } from "@/features/llm/lib/promptChanges";
import type { GenerateForm } from "../lib/generateForm";
import { CharacterTag } from "./ConversationReply";
import { misfits, protectedBy, type Misfit, type Suggestion } from "../lib/conversationLocks";

function misfitText(why: Misfit, field: Suggestion["field"]) {
  if (why === "changed") return "You changed its weight";
  if (why === "more") return "You added another";
  if (why === "full") return "No room for another character";
  if (field === "Characters") return why === "gone" ? "No longer picked" : "Already picked";
  return (why === "gone" ? "No longer in the " : "Already in the ") + (field === "Prompt" ? "prompt" : "negative prompt");
}

/** A proposal's changes, a chip each: pressed is taken by Apply, a click
 * leaves it out or takes it again. One a lock holds, or the draft (`now`,
 * asked about as `base`) no longer fits, is off. */
export function ProposalChips({ changes, base, now, locks = [], skipped, disabled, toggle, whole, tone }: {
  changes: Suggestion[];
  base: GenerateForm;
  now: GenerateForm;
  locks?: string[];
  skipped: number[];
  disabled?: boolean;
  toggle: (i: number) => void;
  /** A whole new prompt: its tags aren't marked as additions, and may well
   * be in the draft already. */
  whole?: boolean;
  /** How a tag reads and why, when not plain. */
  tone?: (c: Suggestion) => { cls: string; tip: string } | undefined;
}) {
  const misfit = misfits(changes, skipped, base, now, locks, whole);
  return changes.map((c, i) => {
    const held = protectedBy(c, locks);
    const why = misfit[i];
    const on = !held && !why && !skipped.includes(i);
    const mark = tone?.(c);
    const plus = whole ? "" : "+ ";
    return (
      <Tooltip key={i} bubble content={why ? misfitText(why, c.field) : mark?.tip} className="max-w-full">
        <Button size="sm" className={cn("h-auto min-h-6 max-w-full whitespace-normal break-words px-2 py-0.5 text-left max-md:min-h-8",
          on && mark?.cls, why && "line-through")}
          disabled={!!held || !!why || disabled} active={on} aria-pressed={on} onClick={() => toggle(i)}>
          <span className="min-w-0">
            {held ? "Locked · " : ""}{c.field === "Negative" && "Negative · "}
            {c.field === "Characters" ? <>
              {c.before && <>{!c.after && "− "}<CharacterTag tag={c.before} removed /></>}{c.before && c.after && " → "}
              {!c.before && plus}{c.after && <CharacterTag tag={c.after} />}
            </> : weightChange(c) ?? <>{c.before && <s>{c.before}</s>}{c.after && (c.before ? " → " : plus) + c.after}</>}
          </span>
        </Button>
      </Tooltip>
    );
  });
}
