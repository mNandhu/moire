import { useState } from "react";
import { flushSync } from "react-dom";
import { Check, ChevronDown, UserRound, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatTag } from "@/features/tags/lib/tags";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { setCharacters } from "@/features/generate/lib/composerEdits";
import { applyChanges, type Change } from "../lib/promptChanges";
import { STATUS_CLS, STATUS_TIP } from "../lib/termStatus";
import type { EditResult } from "../lib/llmApi";

/**
 * The Describe box's Edit prompt proposals: each option's changes to the
 * prompt, the negative and the cast, applied only to the draft they were
 * proposed for. `stale`: the draft changed since, so none is offered.
 */
export function DescribeEdits({
  result,
  form,
  stale,
  setForm,
  onApplied,
  onDismiss,
}: {
  result: EditResult;
  form: GenerateForm;
  stale: boolean;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  onApplied: (next: string, changes: Change[]) => void;
  onDismiss: () => void;
}) {
  const [expanded, setExpanded] = useState<number | null>(null);
  const { prompt } = form;
  return (
    <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
      <div className="flex items-center justify-between text-xs text-faint">
        {stale ? "Draft or attachment changed. Preview again." : <span />}
        <button type="button" aria-label="Dismiss" onClick={onDismiss}><X size={14} /></button>
      </div>
      {!stale && result.variants.map(({ changes, characters, reason, negative = [], dropped = [] }, i) => {
        const next = applyChanges(prompt, changes);
        const nextNegative = applyChanges(form.negative, negative);
        const changed = next !== prompt || nextNegative !== form.negative;
        const swaps = characters.flatMap((after, index) =>
          after === form.characters[index] ? [] : [{ before: form.characters[index] ?? "", after }],
        );
        const apply = () => {
          // Only a draft still as proposed is changed, and only a change
          // made is reported (flushSync: the updater has run).
          let applied = false;
          flushSync(() =>
            setForm((f) => {
              if (f.prompt !== prompt || f.negative !== form.negative || JSON.stringify(f.characters) !== JSON.stringify(form.characters)) return f;
              applied = true;
              const updated = { ...f, prompt: next, negative: nextNegative };
              return swaps.length ? setCharacters(updated, characters) : updated;
            }),
          );
          if (applied) onApplied(next, [...changes, ...swaps]);
        };
        return (
          <div key={i} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
            <div className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-3 gap-y-1 break-words text-xs">
              {result.variants.length > 1 && <div className="whitespace-nowrap text-muted">Option {i + 1}</div>}
              {swaps.map(({ before, after }) => (
                <div key={before} className="flex flex-wrap items-center gap-2">
                  <UserRound size={14} /> Character
                  {before ? <><del className="text-red-300">{formatTag(before)}</del> →</> : "+"}
                  <span className="text-emerald-300">{formatTag(after)}</span>
                </div>
              ))}
              {reason && <span className="text-muted">{reason}</span>}
              {changes.map(({ before, after }, j) => (
                <div key={j} className="flex min-w-0 flex-wrap items-center gap-1">
                  {before && <del className="text-red-300">− {formatTag(before)}</del>}
                  {before && after && <span>→</span>}
                  {after && <ins className="text-emerald-300 no-underline">+ {formatTag(after)}</ins>}
                </div>
              ))}
              {negative.map(({ after }) => (
                <span key={after} className="text-amber-200">Negative · + {formatTag(after)}</span>
              ))}
              {dropped.map((tag) => (
                <Tooltip key={tag} bubble side="up" className="inline" content={<span className="text-xs">{STATUS_TIP.unknown}</span>}>
                  <span className={STATUS_CLS.unknown}>{formatTag(tag)}</span>
                </Tooltip>
              ))}
              {!changed && !swaps.length && !reason && !dropped.length && <span>No applicable changes.</span>}
            </div>
            {changed && (
              <Button
                size="iconSm"
                variant="ghost"
                aria-label={expanded === i ? "Hide full prompt" : "Show full prompt"}
                aria-expanded={expanded === i}
                onClick={() => setExpanded(expanded === i ? null : i)}
              >
                <ChevronDown size={15} className={cn(expanded === i && "rotate-180")} />
              </Button>
            )}
            {(changed || swaps.length > 0) && (
              <Button className="ml-auto shrink-0" size="sm" variant="primary" onClick={apply}>
                <Check size={14} /> Apply
              </Button>
            )}
            {expanded === i && changed && (
              <div className="min-w-0 basis-full whitespace-pre-wrap break-words text-xs text-muted">
                {next !== prompt && <div>{next}</div>}
                {nextNegative !== form.negative && <div>Negative · {nextNegative}</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
