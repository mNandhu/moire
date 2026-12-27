import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { formatTag } from "@/features/tags/lib/tags";
import { imagesText, type Advice, type Mark } from "@/features/llm/lib/advice";
import { CheckpointName, MeanScore, RateBar } from "./CheckpointMarks";

const CELL = "py-1 pl-3 align-middle";

function Rate({ mark }: { mark: Mark | null }) {
  if (mark?.rate == null) return <span className="block text-right text-faint">too few</span>;
  const rate = <RateBar mark={mark} className="flex-1 justify-end" />;
  return mark.unsure ? <Tooltip content="The tagger rarely sees it on any checkpoint" bubble className="flex">{rate}</Tooltip> : <span className="flex">{rate}</span>;
}

/** Two checkpoints compared in an answer: the prompt's tags they differ on
 * or both do badly, then the user's Scores. Counts as they were when it was
 * said, and no better one named. `use` puts the other one in the recipe;
 * absent, it can't be chosen here. */
export function CheckpointCompare({ advice, inUse, use }: {
  advice: Advice;
  /** The checkpoint the recipe has now (its key), whatever it was then. */
  inUse: string;
  use?: { disabled: boolean; run: () => void };
}) {
  const { current, other, tags, of } = advice;
  const sides = other ? [current, other] : [current];
  const scored = sides.some(s => s.scores.count > 0);
  // Nothing counted, and nothing to put beside it.
  if (!other && !scored && !tags.length) return null;
  return (
    <div className="space-y-2 sm:ml-6">
      <div className={cn("overflow-hidden rounded-lg border border-line bg-surface/60 px-3 py-2 [container-type:inline-size]", other ? "max-w-xl" : "max-w-sm")}>
        <table className="w-full table-fixed text-xs text-neutral-200" aria-label={other ? `${current.name} and ${other.name} on this prompt` : `${current.name} on this prompt`}>
          <colgroup><col className={other ? "w-[30%]" : "w-1/2"} />{sides.map(s => <col key={s.key} />)}</colgroup>
          <thead>
            <tr className={cn((tags.length > 0 || scored) && "border-b border-line")}>
              {/* Not the whole prompt: said, or it reads as one doing better on all of it. */}
              <td className="pb-1.5 align-top text-2xs leading-4 tabular-nums text-faint">{tags.length > 0 && tags.length < of && `${tags.length} of ${of} tags`}</td>
              {sides.map(s => (
                <th key={s.key} scope="col" className="pb-1.5 pl-3 text-left align-top font-medium text-neutral-100">
                  <CheckpointName name={s.name} />
                  <span className="block text-2xs font-normal tabular-nums text-faint">{imagesText(s.images)}{s.key === inUse && <span className="[@container_(max-width:24rem)]:block"><span className="[@container_(max-width:24rem)]:hidden"> · </span>in use</span>}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tags.map((t, i) => (
              <tr key={t.tag} className={cn(!i && "[&>*]:pt-2")}>
                <th scope="row" className="py-1 text-left font-normal [overflow-wrap:anywhere]">{formatTag(t.tag)}</th>
                <td className={CELL}><Rate mark={t.current} /></td>
                {other && <td className={CELL}><Rate mark={t.other} /></td>}
              </tr>
            ))}
            {scored && (
              <tr className={cn(tags.length > 0 && "border-t border-line")}>
                <th scope="row" className="py-1.5 text-left font-normal text-muted">Your Scores</th>
                {sides.map(s => (
                  <td key={s.key} className={cn(CELL, "text-right")}>
                    {s.scores.mean != null ? <><MeanScore scores={s.scores} /> <span className="tabular-nums text-faint">({s.scores.count.toLocaleString("en")})</span></>
                      : <span className="tabular-nums text-faint">{s.scores.count > 0 ? `${s.scores.count} scored` : "none"}</span>}
                  </td>
                ))}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {use && other && (
        <Tooltip content={other.key === inUse ? "Already in use" : undefined} bubble className="flex w-fit max-w-full">
          <Button type="button" size="sm" className="min-w-0 max-w-full" disabled={other.key === inUse || use.disabled} onClick={use.run}>
            <span className="shrink-0">Use</span><CheckpointName name={other.name} />
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
