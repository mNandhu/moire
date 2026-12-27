import { plural } from "@/lib/format";
import { useState } from "react";
import { Ban, Check, ChevronDown, CircleAlert, Loader, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { Section } from "@/components/ui/Card";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import {
  isActiveJob,
  jobAgo,
  aiJobPhaseLabel,
  jobStatusLabel,
  imageFileName,
  jobThroughput,
  type AiJob,
} from "@/features/ai/lib/ai";
import { useAiController } from "@/features/ai/hooks/useAiController";

const STATUS_ICON: Record<string, [LucideIcon, string]> = {
  done: [Check, "text-emerald-400"],
  error: [CircleAlert, "text-red-400"],
  cancelled: [Ban, "text-faint"],
};

/** One job on a line: how it went as an icon, in words only when the counts
 * don't say it. Its failed count opens the errors behind it. */
export function JobRow({ job: j }: { job: AiJob }) {
  const [open, setOpen] = useState(false);
  const [Icon, tone] = STATUS_ICON[j.status] ?? [Loader, "text-brand-300"];
  const label = jobStatusLabel(j.status);
  const told = j.status === "done" || (j.status === "error" && j.failed > 0);
  const failed = `${j.failed.toLocaleString()} failed`;
  return (
    <li className="py-1.5 text-xs text-faint tabular-nums">
      <div className="flex items-center gap-2">
        <Icon size={14} aria-hidden="true" className={cn("shrink-0", tone)} />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
          <span className={told ? "sr-only" : "text-muted"}>{label}</span>
          <span className="text-sm text-neutral-200">
            {plural(j.total, "image")}
          </span>
          {j.failed > 0 && (j.errors?.length ? (
            <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
              className="inline-flex items-center gap-0.5 text-red-300 hover:text-red-200">
              {failed}
              <ChevronDown size={12} className={cn("transition-transform", open && "rotate-180")} />
            </button>
          ) : <span className="text-red-300">{failed}</span>)}
          {(j.skipped ?? 0) > 0 && <span>{j.skipped!.toLocaleString()} skipped</span>}
          {!isActiveJob(j.status) && j.rate != null && j.total > 1 && <span>{jobThroughput(j)}</span>}
        </div>
        <span className="shrink-0">{jobAgo(j.created_at)}</span>
      </div>
      {open && (
        <div className="mb-1 ml-[22px] mt-1.5 max-h-40 space-y-1 overflow-auto rounded-lg border border-line bg-canvas p-2 [overflow-wrap:anywhere]">
          {j.errors?.map((e, i) => (
            <div key={`${e.image_id}:${i}`}>
              <span className="font-mono text-muted">{e.image_id}</span>: <span className="text-red-300">{e.error}</span>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

/** Progress of the job that's running now, with its cancel control. */
export function ActiveJob({ job }: { job: AiJob }) {
  const { running, progressPct, cancelJob } = useAiController();
  const processed = job.done + job.failed;
  const speed = jobThroughput(job);
  const label = aiJobPhaseLabel(job);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="text-neutral-200 tabular-nums">
          {label} · {processed.toLocaleString()} of {job.total.toLocaleString()}
          {job.failed > 0 && <span className="text-red-300"> · {job.failed} failed</span>}
        </span>
        <Tooltip content="Cancel" bubble>
          <Button
            size="iconSm"
            variant="ghost"
            onClick={() => cancelJob(job.id)}
            disabled={running || job.status === "cancelling"}
            aria-label="Cancel tagging"
          >
            <X size={16} />
          </Button>
        </Tooltip>
      </div>
      <ProgressBar value={progressPct} aria-label="Tagging progress" />
      {(speed || job.current) && (
        <div className="flex items-baseline gap-3 text-xs text-faint">
          {speed && <span className="shrink-0 tabular-nums text-muted">{speed}</span>}
          {job.current && (
            <span className="min-w-0 flex-1 truncate text-right">
              {imageFileName(job.current)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export function RecentJobs() {
  const { status } = useAiController();
  const jobs = status?.jobs?.recent || [];

  return (
    <Section title="Recent jobs">
      {jobs.length === 0 ? (
        <p className="text-sm text-faint">
          Nothing yet. Jobs you run show up here.
        </p>
      ) : (
        <ul className="-my-1.5">
          {jobs.map((j) => <JobRow key={j.id} job={j} />)}
        </ul>
      )}
    </Section>
  );
}

/** The one destructive action on the page, set apart from the run controls. */
export function ResetAiTags() {
  const { running, clearAllAiTags } = useAiController();
  return (
    <Section
      title="Start over"
      description="Remove AI tags from every image in every library, so the next run tags them from scratch. Manual tags are kept."
      actions={
        <Button variant="dangerSoft" size="sm" onClick={clearAllAiTags} disabled={running}>
          Clear AI tags…
        </Button>
      }
    />
  );
}
