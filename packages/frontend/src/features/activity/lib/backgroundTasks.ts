import { aiJobPhaseLabel } from "@/features/ai/lib/ai";
import { bytesOf, etaLabel, formatDuration } from "@/lib/format";

/**
 * Background work as the activity indicator shows it. The server lists what
 * is running (`/api/v1/background`); this words each item and works out its
 * progress. Pure.
 */

type TaskKind =
  | "scan"
  | "delete"
  | "reproject"
  | "fold"
  | "model_download"
  | "model_load"
  | "ai_job"
  | "face_download"
  | "faces"
  | "outline_download"
  | "likeness_download"
  | "civitai_download"
  | "model_rename"
  | "generate";

export type BackgroundTask = {
  key: string;
  kind: TaskKind | string;
  library_id?: string | null;
  /** The model a CivitAI download is of. */
  name?: string;
  done?: number;
  total?: number | null;
  unit?: "bytes";
  /** AI jobs: "model" while the tagger model downloads or loads. */
  phase?: string | null;
  status?: string;
  job_id?: string;
  /** A one-image AI job's image. */
  image_id?: string;
  /** AI jobs: "unknown" when queued for the images the sensitivity filter
   * hides as having no level yet (or already tagging some when asked to). */
  scope?: string;
  /** AI jobs: images a second, and seconds left at that rate. */
  rate?: number;
  eta_s?: number;
};

export type TaskView = {
  title: string;
  /** "3 of 10 images", "120 of 340 MB"; null when there's nothing to count. */
  detail: string | null;
  /** 0 to 100, or null while the size of the work is unknown. */
  pct: number | null;
  /** "about 25s", where there is only time to go by. */
  left?: string;
};

/** A task's progress in a line: "43% · 320 of 800 images · 5 min left". */
export const taskLine = (v: TaskView): string => [v.pct != null && `${v.pct}%`, v.detail].filter(Boolean).join(" · ");

function count(t: BackgroundTask, noun: string): string | null {
  if (!t.total) return null;
  if (t.unit === "bytes") return bytesOf(t.done ?? 0, t.total);
  return `${(t.done ?? 0).toLocaleString()} of ${t.total.toLocaleString()} ${noun}`;
}

function withEta(detail: string | null, eta?: number, format: (s: number) => string = formatDuration): string | null {
  if (!detail || eta == null || eta < 1) return detail;
  return `${detail} · ${format(eta)} left`;
}

export function taskPct(t: { done?: number | null; total?: number | null }): number | null {
  if (!t.total) return null;
  return Math.min(100, Math.max(0, Math.floor(((t.done ?? 0) / t.total) * 100)));
}

/** How one item reads. `libraryName` names a library by id. */
export function describeTask(
  t: BackgroundTask,
  libraryName: (id: string) => string | undefined = () => undefined,
): TaskView {
  const lib = (t.library_id && libraryName(t.library_id)) || "a library";
  const pct = taskPct(t);
  switch (t.kind) {
    case "scan":
      return {
        title: `Scanning ${lib}`,
        detail: count(t, "files") ?? "Waiting to start",
        pct,
      };
    case "delete":
      return { title: `Deleting ${lib}`, detail: null, pct: null };
    case "reproject":
      return {
        title: t.library_id ? `Reading prompts in ${lib}` : "Reading prompts",
        detail: count(t, "images"),
        pct,
      };
    case "fold":
      return { title: `Handing ${lib}'s subfolders to their libraries`, detail: count(t, "images"), pct };
    case "model_download":
      return { title: "Downloading the tagging model", detail: count(t, ""), pct };
    case "model_load":
      return { title: "Loading the tagging model", detail: null, pct: null };
    case "ai_job":
      if (t.phase === "model" || t.status === "queued") {
        return {
          title: "AI tagging",
          detail: aiJobPhaseLabel({ status: t.status ?? "running", phase: t.phase }),
          pct: null,
        };
      }
      return { title: "AI tagging", detail: withEta(count(t, "images"), t.eta_s), pct };
    case "face_download":
      return { title: "Downloading the face model", detail: count(t, ""), pct };
    case "outline_download":
      return { title: "Downloading the outline model", detail: count(t, ""), pct };
    case "likeness_download":
      return { title: "Downloading the likeness model", detail: count(t, ""), pct };
    case "civitai_download":
      return { title: `Downloading ${t.name ?? "a model"}`, detail: count(t, ""), pct };
    case "model_rename":
      return { title: "Renaming a model's file", detail: null, pct: null };
    case "faces":
      return { title: "Centering avatars on faces", detail: count(t, "images"), pct };
    case "generate":
      return {
        title: "Generating",
        // A generation estimate is rounded and said as "about" (features/generate/lib/eta.ts).
        detail: withEta(t.total ? `${t.total} in the ComfyUI queue` : null, t.eta_s, etaLabel),
        pct: null,
        left: t.eta_s != null && t.eta_s >= 1 ? etaLabel(t.eta_s) : undefined,
      };
    default:
      return { title: "Working", detail: count(t, "items"), pct };
  }
}

/** How many tasks of each kind have ended since the server started. */
export type EndedCounts = Record<string, number>;

/** The kinds of work that ended between two polls, including work that
 * started and ended between them (never listed as running). A restarted
 * server's counts start over; anything lower than before counts as ended. */
export function endedKinds(before: EndedCounts, after: EndedCounts): Set<string> {
  return new Set(Object.keys(after).filter((k) => after[k] !== (before[k] ?? 0)));
}

/** The kinds of work that just started. */
export function startedKinds(before: readonly BackgroundTask[], after: readonly BackgroundTask[]): Set<string> {
  const was = new Set(before.map((t) => t.key));
  return new Set(after.filter((t) => !was.has(t.key)).map((t) => t.kind));
}

/** The running AI job queued for the images the sensitivity filter hides
 * as unknown (a "Tag them", or a job already tagging some of them when it
 * was asked), if any. Other AI jobs are not the banner's. */
export function unknownAiJob(tasks: readonly BackgroundTask[] | undefined): BackgroundTask | null {
  return tasks?.find((t) => t.kind === "ai_job" && !!t.job_id && t.scope === "unknown") ?? null;
}
