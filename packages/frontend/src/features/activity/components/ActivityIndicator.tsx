import { useState } from "react";
import { Link } from "react-router-dom";
import { ChevronUp, Hand, Loader2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { describeTask, taskLine, type BackgroundTask, type TaskView } from "@/features/activity/lib/backgroundTasks";
import { libraryPageHref, useLibraries } from "@/features/library/lib/libraries";
import { useBackgroundTasks, useCancelAiJob, useGoingRun } from "@/features/activity/hooks/useBackgroundTasks";
import { Button, ProgressBar, Tooltip } from "@/components/ui";
import { runHref } from "@/features/generate/lib/runHref";

/** Where a task's own page is, if it has one. */
function hrefOf(t: BackgroundTask): string | null {
  if (t.library_id && t.kind !== "delete") return libraryPageHref(t.library_id);
  if (t.kind === "ai_job" || t.kind === "model_download" || t.kind === "model_load") return "/ai-tagging";
  if (t.kind === "generate") return "/generations";
  return null;
}

function Row({ task, view }: { task: BackgroundTask; view: TaskView }) {
  const { cancel, cancelling } = useCancelAiJob();
  const row = <LinkedRow task={task} view={view} />;
  // An AI job runs for minutes to an hour: stoppable from here, not only
  // from the AI Tagging page.
  if (task.kind !== "ai_job" || !task.job_id) return row;
  const jobId = task.job_id;
  return (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{row}</div>
      <Button
        size="iconSm"
        variant="ghost"
        aria-label="Cancel AI tagging"
        pending={cancelling === jobId}
        onClick={() => void cancel(jobId)}
      >
        <X size={14} />
      </Button>
    </div>
  );
}

function LinkedRow({ task, view }: { task: BackgroundTask; view: TaskView }) {
  const href = hrefOf(task);
  const body = (
    <>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="truncate text-neutral-200">{view.title}</span>
        {view.pct != null && <span className="ml-auto tabular-nums text-faint">{view.pct}%</span>}
      </div>
      {view.detail && <div className="truncate text-[11px] text-faint">{view.detail}</div>}
      <ProgressBar
        value={view.pct ?? 0}
        className={cn("mt-1 h-1", view.pct == null && "animate-pulse")}
        aria-label={view.title}
      />
    </>
  );
  return href ? (
    <Link to={href} className="block rounded-md px-2 py-1.5 hover:bg-raised/60">
      {body}
    </Link>
  ) : (
    <div className="px-2 py-1.5">{body}</div>
  );
}

/** A run that stands still until the user goes to it. */
function RunWaiting({ collapsed }: { collapsed: boolean }) {
  const run = useGoingRun();
  if (run?.state !== "waiting" && run?.state !== "paused") return null;
  const says = `${run.kind === "sweep" ? "Calibration" : "Experiment"} ${run.state === "paused" ? "paused" : "needs you"}`;
  const to = runHref(run.id, run.thread);
  return collapsed ? (
    <Tooltip content={says} bubble className="flex justify-center">
      <Link to={to} aria-label={says} className="rounded-lg p-2 text-amber-300 hover:bg-raised/60"><Hand size={18} /></Link>
    </Tooltip>
  ) : (
    <Link to={to} className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-amber-300 hover:bg-raised/60">
      <Hand size={14} className="shrink-0" />{says}
    </Link>
  );
}

/**
 * The sidebar's line for background work: scans, model downloads, AI
 * tagging, deletes. Hidden when nothing runs; expands into the full list.
 * Over it, a run that waits for the user.
 */
export function ActivityIndicator({ collapsed }: { collapsed: boolean }) {
  return <><RunWaiting collapsed={collapsed} /><Tasks collapsed={collapsed} /></>;
}

function Tasks({ collapsed }: { collapsed: boolean }) {
  const { data: tasks = [] } = useBackgroundTasks();
  const { data: libraries } = useLibraries({ poll: false });
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;

  const name = (id: string) => {
    const l = libraries?.find((x) => x._id === id);
    return l ? l.name || l.path : undefined;
  };
  const views = tasks.map((t) => ({ task: t, view: describeTask(t, name) }));
  const first = views[0].view;
  const more = views.length - 1;
  const tip = (
    <ul className="space-y-1.5">
      {views.map(({ task, view }) => {
        const says = taskLine(view);
        return <li key={task.key}><span className="block">{view.title}</span>{says && <span className="block text-xs tabular-nums text-muted">{says}</span>}</li>;
      })}
    </ul>
  );
  const summary = views.map(({ view }) => [view.title, view.detail].filter(Boolean).join(": ")).join("\n");

  if (collapsed) {
    return (
      <Tooltip content={tip} bubble side="up" className="flex w-full justify-center">
        <div className="flex w-full justify-center py-2 text-brand-300" role="status" aria-label={summary}>
          <Loader2 size={18} className="animate-spin" />
        </div>
      </Tooltip>
    );
  }

  return (
    <div role="status" aria-live="polite">
      {open && (
        <div className="mb-1 max-h-72 overflow-y-auto space-y-0.5">
          {views.map(({ task, view }) => (
            <Row key={task.key} task={task} view={view} />
          ))}
        </div>
      )}
      <Tooltip content={open ? null : tip} bubble side="up" className="w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-muted hover:bg-raised/60 hover:text-neutral-100"
      >
        <Loader2 size={14} className="shrink-0 animate-spin text-brand-300" />
        <span className="min-w-0 flex-1 truncate">
          {open ? "Background work" : first.title}
          {!open && (first.pct != null || first.left) && <span className="tabular-nums text-faint"> {first.pct != null ? `${first.pct}%` : first.left}</span>}
        </span>
        {more > 0 && !open && <span className="shrink-0 text-faint">+{more}</span>}
        <ChevronUp size={14} className={cn("shrink-0 transition-transform", !open && "rotate-180")} />
      </button>
      </Tooltip>
    </div>
  );
}
