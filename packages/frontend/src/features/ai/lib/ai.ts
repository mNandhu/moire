// AI tagging domain: the Tagger/Model lifecycle, AI Jobs, and AI Settings as
// the frontend sees them. Status predicates are pure (the test surface); the
// polling cadence that used to be hand-rolled in three places now derives from
// them. See CONTEXT.md › AI Job, Tagger / Model, AI Settings.
import { formatDuration, roughDuration, plural } from "@/lib/format";
import { api, apiJson } from "@/lib/api";


export type AISettings = {
  model_repo: string;
  general_thresh: number;
  character_thresh: number;
  general_mcut: boolean;
  character_mcut: boolean;
  max_general: number;
  max_character: number;
  idle_unload_s: number;
  cache_dir: string;
  prompt_positive_only: boolean;
  /** Crop character avatars to the face, once the face model is downloaded. */
  face_detect: boolean;
  /** Lift what an AI insight points at off the picture, once the outline
   * model is downloaded. */
  insight_outlines: boolean;
  /** Let the likeness model break a tie in an experiment towards an image,
   * once it is downloaded. */
  character_likeness: boolean;
  /** Tag new images as they arrive, and the backlog when switched on. */
  auto_tag: boolean;
};

/** How long tagging takes here: the rate a run measured on this machine,
 * and the device the tagger runs on. */
export type AiEstimate = {
  device: "cpu" | "gpu";
  /** Null until a run has measured this machine with this model. */
  seconds_per_image: number | null;
};

/** A small model that is downloaded only when asked for (faces, outlines,
 * likeness). */
export type OptionalModelStatus = {
  model: string;
  enabled: boolean;
  downloaded: boolean;
  download: {
    status: string;
    error: string | null;
    cancel_requested: boolean;
    done: number | null;
    total: number | null;
  };
};

export type OptionalModelCommand = "download" | "download-cancel";

/** Whether to offer the download: known, and neither here nor on its way. Pure. */
export function canOffer(s: OptionalModelStatus | undefined | null): boolean {
  return !!s && !s.downloaded && s.download.status !== "downloading";
}

/** The face detector that crops character avatars: its model download and
 * the avatars waiting to be looked at. */
export type FaceStatus = OptionalModelStatus & {
  /** Avatar images waiting to be looked at. */
  pending: number;
};

/** The face model is downloading or avatars are waiting. Pure. */
export function isFacesBusy(s: FaceStatus | undefined | null): boolean {
  return !!s && (s.download.status === "downloading" || s.pending > 0);
}

/** A single failure recorded while an AI Job processed one image. */
type AiJobError = { image_id: string; error: string };

export type AiJob = {
  id: string;
  created_at: number;
  status: string;
  total: number;
  done: number;
  failed: number;
  skipped?: number;
  current?: string | null;
  /** "model" while the tagger model downloads or loads, then "tagging". */
  phase?: string | null;
  /** Why the whole job failed (the model wouldn't load). */
  error?: string | null;
  errors?: AiJobError[];
  /** Images a second since the first image; absent until one is through. */
  rate?: number;
  /** Seconds spent tagging (until now, or until the job ended). */
  elapsed_s?: number;
  /** Seconds left at the current rate; running jobs only. */
  eta_s?: number;
};

export type AIStatus = {
  model: {
    loaded: boolean;
    repo?: string | null;
    last_used?: number;
    idle_unload_s?: number;
    device?: "cpu" | "gpu";
  };
  model_load?: {
    status: string;
    error?: string | null;
    loading_for?: [string, string] | null;
    available?: boolean;
  };
  model_download?: {
    status: string;
    cancel_requested?: boolean;
    error?: string | null;
    /** Bytes over the files whose size is known; null until one is. */
    done?: number | null;
    total?: number | null;
    files?: Array<{
      name: string;
      status: string;
      downloaded: number;
      total?: number | null;
      error?: string | null;
    }>;
  };
  jobs: { recent: AiJob[]; queue_depth: number };
  /** Absent from older backends; null when the stored rates couldn't be
   * read (unknown, not unmeasured). */
  estimate?: AiEstimate | null;
  settings: AISettings;
};

export type AiLibraryCoverage = {
  library_id: string;
  total: number;
  ai_tagged: number;
};

/** AI-tag coverage across the collection (and per library). */
export type AiCoverage = {
  total: number;
  ai_tagged: number;
  /** Not AI-tagged (may still carry manual or prompt tags). */
  untagged: number;
  /** No tags of any kind. Absent from older backends. */
  no_tags?: number;
  per_library: AiLibraryCoverage[];
};

const TERMINAL = new Set(["done", "error", "cancelled"]);
const ACTIVE = new Set(["queued", "running", "cancelling"]);

/** An AI Job in a terminal state no longer needs polling. */
export function isTerminalJob(status: string | undefined | null): boolean {
  return !!status && TERMINAL.has(status);
}

/** An AI Job still doing work (poll faster, allow cancel). */
export function isActiveJob(status: string | undefined | null): boolean {
  return !!status && ACTIVE.has(status);
}

/**
 * Whether the AI subsystem is doing anything that warrants a faster poll:
 * a model loading/downloading, or any recent job still active.
 */
export function isStatusBusy(s: AIStatus | undefined | null): boolean {
  if (!s) return false;
  return (
    s.model_load?.status === "loading" ||
    s.model_download?.status === "downloading" ||
    (s.jobs?.recent ?? []).some((j) => isActiveJob(j.status))
  );
}

// --- Reads ------------------------------------------------------------------

export function fetchAiStatus(signal?: AbortSignal): Promise<AIStatus> {
  return api<AIStatus>("/api/v1/ai/status", { signal });
}

export function fetchAiJob(id: string, signal?: AbortSignal): Promise<AiJob> {
  return api<AiJob>(`/api/v1/ai/jobs/${encodeURIComponent(id)}`, { signal });
}

/**
 * Whole-number percent of `part` in `whole` for coverage readouts. Rounds
 * down, and only a complete set reads 100%: plain rounding showed
 * "100% · 4 to go" at 9,996 of 10,000. Any progress at all reads at least 1%.
 */
export function coveragePct(part: number, whole: number): number {
  if (!whole || part <= 0) return 0;
  if (part >= whole) return 100;
  return Math.min(99, Math.max(1, Math.floor((part / whole) * 100)));
}

/**
 * "just now" / "5 min ago" / "3 h ago" / "2 days ago" for a job's
 * `created_at` (epoch seconds). `now` is injectable for tests.
 */
export function jobAgo(createdAtS: number, nowMs: number = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - createdAtS));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${plural(d, "day")} ago`;
}

/** What the "Run AI tagging" button says while its job runs; null when
 * there's no job. The model's own download and load show beside it. */
export function aiJobLabel(job: Pick<AiJob, "status" | "phase"> | null | undefined): string | null {
  if (!job) return null;
  if (job.status === "queued" || job.status === "cancelling" || job.phase === "model") {
    return `${aiJobPhaseLabel(job)}…`;
  }
  return "Tagging…";
}

/** The one wording of where a job is: its status, except that a running job
 * still waiting on the tagger model says so. Used by the run button, the jobs
 * list and the activity indicator. */
export function aiJobPhaseLabel(job: Pick<AiJob, "status" | "phase">): string {
  if (job.phase === "model" && job.status !== "queued" && job.status !== "cancelling") {
    return "Waiting for model";
  }
  return jobStatusLabel(job.status);
}

/** The toast for a cancel request's answer: `ok` is false when the job had
 * already ended. One wording for every place that cancels a job. */
export function cancelJobMessage(ok: boolean, autoTagOff = false): [string, "success" | "info"] {
  if (!ok) return ["Job already finished", "info"];
  // Auto-tag would queue the same images again: the cancel turned it off.
  return [autoTagOff ? "Cancelled, and auto-tag is off" : "Cancellation requested", "success"];
}


/** "3.2 images/s", or per minute when slower than one a second. */
export function formatRate(rate: number): string {
  if (rate >= 1) return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} images/s`;
  const perMin = Math.round(rate * 60);
  if (perMin < 1) return "under 1 image/min";
  return `${plural(perMin, "image")}/min`;
}

/** An image id's file name: the id is `{library_id}:{relative/path}`, and
 * the path itself may hold colons. */
export function imageFileName(imageId: string): string {
  const path = imageId.slice(imageId.indexOf(":") + 1);
  return path.split(/[\\/]/).pop() || path;
}

/** A job's speed for a progress line: "3.2 images/s · 2 min left" while
 * running, "3.2 images/s · 4 min" once ended; null before it's measurable. */
export function jobThroughput(job: Pick<AiJob, "rate" | "eta_s" | "elapsed_s">): string | null {
  if (job.rate == null) return null;
  const parts = [formatRate(job.rate)];
  if (job.eta_s != null) parts.push(job.eta_s < 1 ? "almost done" : `${formatDuration(job.eta_s)} left`);
  else if (job.elapsed_s != null) parts.push(formatDuration(job.elapsed_s));
  return parts.join(" · ");
}

/** Seconds to AI-tag `images` at the rate a run measured on this computer;
 * null until one has (a typical device rate can be well off). */
export function taggingSeconds(images: number, est: AiEstimate | undefined | null): number | null {
  const perImage = est?.seconds_per_image;
  if (perImage == null || !(perImage > 0) || images <= 0) return null;
  return images * perImage;
}

/** Images a timing run tags: a few over the fewest a run records its rate
 * from (`services/ai/estimate.py` `MIN_IMAGES`, 20), so an image that fails
 * or another job holds still leaves enough. */
export const TIMING_RUN = 25;

/** Offer a timing run: no measured rate yet, and enough images left for one. */
export function canTimeRun(est: AiEstimate | undefined | null, untagged: number): boolean {
  return est != null && est.seconds_per_image == null && untagged >= TIMING_RUN;
}

/** "about 3 min", "about 2.4 h": rough on purpose (the rate varies). */
export function aboutDuration(seconds: number): string {
  return `about ${roughDuration(seconds)}`;
}

export type LibraryCoverageRow = AiLibraryCoverage & { name: string; untagged: number; pct: number };

/** Per-library coverage for the AI Tagging page: the libraries with work
 * left, most untagged first, and those already fully tagged. */
export function libraryCoverageRows(
  perLibrary: readonly AiLibraryCoverage[],
  nameOf: (id: string) => string,
): { todo: LibraryCoverageRow[]; done: LibraryCoverageRow[] } {
  const rows = perLibrary.map((l) => ({
    ...l,
    name: nameOf(l.library_id),
    untagged: Math.max(0, l.total - l.ai_tagged),
    pct: coveragePct(l.ai_tagged, l.total),
  }));
  const byName = (a: LibraryCoverageRow, b: LibraryCoverageRow) => a.name.localeCompare(b.name);
  return {
    todo: rows.filter((r) => r.untagged > 0).sort((a, b) => b.untagged - a.untagged || byName(a, b)),
    done: rows.filter((r) => r.untagged === 0).sort(byName),
  };
}

/** Human status for a job row. */
export function jobStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "cancelling":
      return "Cancelling";
    case "done":
      return "Done";
    case "error":
      return "Finished with errors";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

export function fetchAiCoverage(signal?: AbortSignal): Promise<AiCoverage> {
  return api<AiCoverage>("/api/v1/ai/coverage", { signal });
}

export function fetchFaces(signal?: AbortSignal): Promise<FaceStatus> {
  return api<FaceStatus>("/api/v1/ai/faces", { signal });
}

/** The model that finds the outline of what an AI insight points at. */
export function fetchOutlineModel(signal?: AbortSignal): Promise<OptionalModelStatus> {
  return api<OptionalModelStatus>("/api/v1/ai/outlines", { signal });
}

/** The model that says how alike two characters are. */
export function fetchLikenessModel(signal?: AbortSignal): Promise<OptionalModelStatus> {
  return api<OptionalModelStatus>("/api/v1/ai/likeness", { signal });
}

/** One image's face (null without one, or with face detection off) and
 * shape (width / height): where the avatar crop editor starts. */
export type ImageFace = { face: [number, number, number, number] | null; aspect: number | null };

export function fetchImageFace(imageId: string, signal?: AbortSignal): Promise<ImageFace> {
  return api<ImageFace>(`/api/v1/ai/faces/image/${encodeURIComponent(imageId)}`, { signal });
}

export function fetchAiSettings(): Promise<AISettings> {
  return api<AISettings>("/api/v1/ai/settings");
}

// --- Commands ---------------------------------------------------------------
//
// Every AI mutation the UI can issue. These used to live inside the AI controller,
// fused to toast + busy-flag state, which meant six endpoints existed in exactly
// one React hook and `/jobs/:id/cancel` had two adapters that disagreed on whose
// job it was. The context now owns state and toast policy; it knows no URLs.

export const AI_STATUS_KEY = ["aiStatus"] as const;
export const FACES_KEY = ["ai", "faces"] as const;
export const OUTLINE_MODEL_KEY = ["ai", "outlines"] as const;
export const LIKENESS_MODEL_KEY = ["ai", "likeness"] as const;
export const aiJobKey = (jobId: string | null) => ["aiJob", jobId] as const;

const POST = { method: "POST" } as const;

const postJson = <T>(url: string, body: unknown) => apiJson<T>(url, "POST", body);

/** Queue an AI tagging job for the given image ids; returns the job id. */
/** Queue AI tagging. `retag` first clears the images' AI tags and rating. */
export function postAiTag(
  ids: string[],
  opts: { retag?: boolean } = {},
): Promise<{ job_id: string }> {
  return postJson<{ job_id: string }>("/api/v1/ai/tag", { ids, ...opts });
}

export type ImageTagResult = {
  /** The body features among `general_tags` (hair, eyes, ...), most likely first. */
  identity: string[];
  /** The attire among `general_tags`, most likely first. */
  outfit: string[];
  /** [tag, probability], most likely first. */
  general_tags: [string, number][];
  character_tags: [string, number][];
  rating: Record<string, number>;
  /** The server's name for the picture, held for a while (`setCharacterPicture`). */
  picture: string;
};

/** Tag a picture that isn't in the library (the file's bytes as the body);
 * nothing is saved. Loads the model first if it isn't. */
export function postAiTagImage(file: Blob, signal?: AbortSignal): Promise<ImageTagResult> {
  return api<ImageTagResult>("/api/v1/ai/tag-image", {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
    signal,
  });
}

/** Tag the picture at a public link; the server fetches it (never from
 * loopback or the LAN). */
export function postAiTagImageUrl(url: string, signal?: AbortSignal): Promise<ImageTagResult> {
  return apiJson<ImageTagResult>("/api/v1/ai/tag-image-url", "POST", { url }, { signal });
}

/** Request cancellation of an AI tagging job. Returns whether the backend
 * accepted the request (false if the job already finished). */
export function postAiJobCancel(id: string): Promise<{ ok: boolean; auto_tag_off?: boolean }> {
  return api<{ ok: boolean; auto_tag_off?: boolean }>(
    `/api/v1/ai/jobs/${encodeURIComponent(id)}/cancel`,
    POST
  );
}

export function saveAiSettings(settings: AISettings): Promise<AISettings> {
  return postJson<AISettings>("/api/v1/ai/settings", settings);
}

export function postModelLoad(): Promise<{ started: boolean }> {
  return api<{ started: boolean }>("/api/v1/ai/model/load", POST);
}

export function postModelLoadCancel(): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>("/api/v1/ai/model/load-cancel", POST);
}

export function postModelDownloadCancel(): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>("/api/v1/ai/model/download-cancel", POST);
}

export function postModelUnload(): Promise<unknown> {
  return api("/api/v1/ai/model/unload", POST);
}

/** A face-model command (`download`, `download-cancel`); returns the new status. */
export function postFaces(command: OptionalModelCommand): Promise<FaceStatus> {
  return api<FaceStatus>(`/api/v1/ai/faces/${command}`, POST);
}

/** The same for the outline model. */
export function postOutlineModel(command: OptionalModelCommand): Promise<OptionalModelStatus> {
  return api<OptionalModelStatus>(`/api/v1/ai/outlines/${command}`, POST);
}

/** The same for the likeness model. */
export function postLikenessModel(command: OptionalModelCommand): Promise<OptionalModelStatus> {
  return api<OptionalModelStatus>(`/api/v1/ai/likeness/${command}`, POST);
}

/** Queue AI tagging for the images that have no AI tags yet, newest first:
 * all of them, or the newest `limit`. */
export function postTagUntagged(
  limit: number | null,
  libraryId?: string,
  { unknown = false }: { unknown?: boolean } = {},
): Promise<{ job_id: string | null; queued: number; skipped?: number }> {
  return postJson<{ job_id: string | null; queued: number; skipped?: number }>("/api/v1/ai/tag-untagged", {
    ...(limit != null ? { limit } : {}),
    ...(libraryId ? { library_id: libraryId } : {}),
    // Only images with no sensitivity level yet (the filter hides them).
    ...(unknown ? { unknown } : {}),
  });
}

/** Change some AI settings, leaving the rest; returns them all. */
export function postAiSettingsPatch(patch: Partial<AISettings>): Promise<AISettings> {
  return postJson<AISettings>("/api/v1/ai/settings", patch);
}

/** Remove AI tags + AI metadata from every image (manual tags are kept). */
export function postClearAiTags(): Promise<{
  matched: number;
  modified: number;
}> {
  return api<{ matched: number; modified: number }>(
    "/api/v1/ai/clear-ai-tags",
    POST
  );
}
