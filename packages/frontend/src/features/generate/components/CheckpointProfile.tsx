import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatTag } from "@/features/tags/lib/tags";
import { changesLine, imagesText, verdictsText, type CheckpointRow } from "@/features/llm/lib/advice";
import { useTried } from "@/features/llm/lib/adviceApi";
import { MeanScore, RateBar, StateSquare } from "./CheckpointMarks";

/** The most trials listed. */
const MAX_TRIED = 5;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-3 first:mt-0">
      <h4 className="mb-1 text-2xs text-faint">{title}</h4>
      {children}
    </section>
  );
}

/** All that is known of one checkpoint for the prompt: how often it draws
 * each tag, the user's Scores, and what was tried on it in this workflow.
 * Three things apart, each with its count; one with nothing is left out.
 * The Scores lead: a long prompt's tags would push them out of view.
 * `under` its row, which has the name and the image count already. */
export function CheckpointProfile({ row, workflow, under, children }: {
  row: CheckpointRow; workflow: string; under?: boolean;
  /** Its calibration, after the Scores. */
  children?: ReactNode;
}) {
  const tried = useTried(row.key, workflow, row.trials.total > 0).data ?? [];
  return (
    <div className="text-xs text-neutral-200">
      {/* The row cuts a long name. */}
      {(!under || row.name.length > 20) && <p className="text-sm font-medium leading-snug text-neutral-100 [overflow-wrap:anywhere]">{row.name}</p>}
      {(!under || row.scores.count > 0) && (
        <p className="mt-0.5 flex flex-wrap gap-x-1 tabular-nums text-faint">
          {!under && imagesText(row.images)}
          {!under && row.scores.count > 0 && <span aria-hidden>·</span>}
          {row.scores.count > 0 && <span>{row.scores.mean != null && <><MeanScore scores={row.scores} /> from </>}{row.scores.count.toLocaleString("en")} scored</span>}
        </p>
      )}
      {children}
      {row.tags.length > 0 && (
        <Part title="This prompt">
          <ul>
            {row.tags.map(t => (
              <li key={t.tag} className="grid min-h-[1.375rem] grid-cols-[9px_minmax(0,1fr)_9rem] items-center gap-x-2">
                <StateSquare state={t.state} unsure={t.unsure} />
                <span className="truncate">{formatTag(t.tag)}</span>
                {t.rate == null ? <span className="text-right text-faint">{t.n ? `${imagesText(t.n)}, too few` : "no images"}</span>
                  : t.unsure ? <Tooltip content="The tagger rarely sees it on any checkpoint" bubble className="flex min-w-0"><RateBar mark={t} className="flex-1" /></Tooltip>
                  : <RateBar mark={t} />}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {tried.length > 0 && (
        <Part title="Tried here">
          <ul className="space-y-1">
            {tried.slice(0, MAX_TRIED).map(o => (
              <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 [overflow-wrap:anywhere]">{changesLine(o)}{o.aspect && <span className="text-faint"> · {o.aspect}</span>}</span>
                <span className="ml-auto shrink-0 tabular-nums text-faint">{verdictsText(o)}</span>
              </li>
            ))}
            {tried.length > MAX_TRIED && <li className="text-faint">{tried.length - MAX_TRIED} more</li>}
          </ul>
        </Part>
      )}
    </div>
  );
}
