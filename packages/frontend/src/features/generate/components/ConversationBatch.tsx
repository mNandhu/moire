import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/cn";
import { durationWords } from "@/lib/format";
import type { TakePart } from "../lib/takeRecipe";
import type { Batch } from "../lib/generate";
import { batchProgress } from "../lib/batches";
import { useLiveQueue } from "../hooks/useLiveQueue";
import type { Shot } from "../hooks/useConversationRuns";
import { legWhen } from "./QueueFrames";
import { ConversationOutput, VerdictMark, type OutputVerdict } from "./ConversationOutput";
import type { CompareOption } from "./ComparePick";

/** A batch the conversation queued: its state line, then the output shown
 * (the active one, else the one last selected, else the first) with the
 * batch's others under it. */
export function ConversationBatch({ id, batch, loading, group, active, selected, number, vision, select, fix, take, build, compare, seeds, verdict, original }: {
  id: number;
  batch?: Batch;
  loading: boolean;
  group: Shot[];
  active?: Shot;
  /** The output last selected in this batch (id). */
  selected?: string;
  number: (shot: Shot) => number;
  vision: boolean;
  select: (shot: Shot) => void;
  fix: (message: string) => void;
  take?: (shot: Shot, parts: readonly TakePart[]) => void;
  /** Build from an output (`baseline`, the one built from now). */
  build?: { baseline?: string; run?: (shot: Shot) => void };
  /** Compare an output with another of the thread's. */
  compare?: (shot: Shot) => { options: CompareOption[]; pick: (other: string) => void } | undefined;
  /** Queue more like an output, on new seeds. */
  seeds?: { run: (shot: Shot, count: number) => void; pending: boolean };
  verdict?: (shot: Shot) => OutputVerdict;
  /** More seeds: the output it is of, first in the strip. */
  original?: Shot;
}) {
  // The original has its own batch: here only while picked here.
  const [onOriginal, setOnOriginal] = useState(false);
  const picked = (onOriginal && group.length && original && active?.image._id === original.image._id ? original : undefined) ?? (active && group.includes(active) ? active : undefined)
    ?? group.find(s => s.image._id === selected) ?? group[0];
  // A cancelled request's images won't come: out of the count.
  const asked = (r: Batch["requests"][number]) => Math.max(r.images ?? 1, r.outputs.length);
  const kept = batch?.requests.filter(r => r.state !== "cancelled" || r.outputs.length) ?? [];
  const expected = kept.reduce((n, r) => n + asked(r), 0);
  const cancelled = batch?.requests.filter(r => r.state === "cancelled" && !r.outputs.length)
    .reduce((n, r) => n + asked(r), 0) ?? 0;
  const arriving = batch?.requests.some(r => r.outputs.some(o => o.arriving));
  const hidden = batch?.requests.flatMap(r => r.outputs).filter(o => o.hidden).length ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-lg bg-surface px-3 py-1 text-xs text-muted">
        {batch?.state === "running" && <Loader2 size={14} className="shrink-0 animate-spin text-brand-300" />}
        {batch ? <Link className="flex min-w-0 items-center gap-2 hover:text-brand-300" to={`/generations/${id}`}
          state={{ back: "/generate?mode=conversation" }}>
          <span className="capitalize">{batch.state === "running" ? "Generating" : batch.state}</span>
          <span className="shrink-0 tabular-nums">{group.length}/{expected}</span>
          {cancelled > 0 && <span className="shrink-0">· {cancelled} cancelled</span>}
          <span className="truncate">{batch.name}</span>
        </Link>
          : loading ? "Loading batch…" : "Batch unavailable"}
        {(batch?.state === "running" || batch?.state === "paused") ? <BatchClock id={id} />
          : batch && <BatchTook batch={batch} />}
      </div>
      {picked && (
        <ConversationOutput key={picked.image._id} image={picked.image} number={number(picked)}
          vision={vision} active={active === picked} select={() => select(picked)} fix={fix}
          take={take && (parts => take(picked, parts))}
          build={build && { baseline: build.baseline === picked.image._id, run: build.run && (() => build.run!(picked)) }}
          compare={compare?.(picked)}
          seeds={seeds && { run: count => seeds.run(picked, count), pending: seeds.pending }}
          verdict={verdict?.(picked)}
          strip={(group.length > 1 || original) && (
            <div className="flex flex-wrap gap-2 p-1" role="group" aria-label={`Batch ${id} images`}>
              {[...(original ? [original] : []), ...group].map(shot => (
                <button key={shot.image._id} aria-label={shot === original ? `Select the original, #${number(shot)}` : `Select image #${number(shot)}`} aria-pressed={picked === shot}
                  onClick={() => { setOnOriginal(shot === original); select(shot); }}
                  className={cn("relative h-16 w-14 shrink-0 overflow-hidden rounded-lg bg-raised aria-pressed:ring-2", active === shot ? "aria-pressed:ring-brand-400" : "aria-pressed:ring-neutral-400", shot === original && "mr-2")}>
                  {shot.image.thumb_url && <img loading="lazy" src={shot.image.thumb_url} className="h-full w-full object-cover" alt="" />}
                  <VerdictMark verdict={verdict?.(shot).current?.verdict} />
                  {shot === original && <span className="absolute inset-x-0 top-0 bg-black/70 text-center text-2xs text-white">Original</span>}
                  <span className="absolute bottom-0 left-0 rounded-tr bg-black/70 px-1 text-2xs text-white">#{number(shot)}</span>
                </button>
              ))}
            </div>
          )} />
      )}
      {arriving && <p className="text-xs text-muted">Importing outputs…</p>}
      {hidden > 0 && <p className="text-xs text-muted">{hidden} hidden by the sensitivity filter</p>}
    </div>
  );
}

/** How long a finished batch took, as the batch list says it. */
function BatchTook({ batch }: { batch: Batch }) {
  const { took } = batchProgress(batch.requests);
  return took ? <span className="shrink-0 tabular-nums">{durationWords(took.total)}</span> : null;
}

/** Time left on a queued batch, ticking: its own component so only it
 * redraws each second. */
function BatchClock({ id }: { id: number }) {
  const q = useLiveQueue();
  const leg = q?.legs.find(l => l.id === id);
  return q && leg ? <span className="shrink-0 tabular-nums text-brand-200">{legWhen(leg, q.paused)}</span> : null;
}
