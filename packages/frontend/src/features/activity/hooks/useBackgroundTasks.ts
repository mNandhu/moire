import { llmKeys } from "@/features/llm/lib/llmKeys";
import { PHONE } from "@/lib/screen";
import { MODELS_KEY, PROFILES_KEY } from "@/features/generate/lib/generate";
import { MODEL_NAMES_KEY } from "@/features/metadata/lib/modelNamesApi";
import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, FolderOpen, Sparkles, Wand2, type LucideIcon } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "@/lib/api";
import { useToast } from "@/components/ui/Toasts";
import {
  endedKinds,
  startedKinds,
  type BackgroundTask,
  type EndedCounts,
} from "@/features/activity/lib/backgroundTasks";
import { AI_COVERAGE_KEY } from "@/features/images/lib/queries";
import { LIBRARIES_KEY, LIBRARY_SHOWN_KEY } from "@/features/library/lib/libraries";
import { TAGS_KEY } from "@/features/tags/lib/queries";
import { AI_STATUS_KEY, LIKENESS_MODEL_KEY, OUTLINE_MODEL_KEY, cancelJobMessage, postAiJobCancel } from "@/features/ai/lib/ai";
import { SENSITIVITY_KEY, useSensitivity } from "@/features/tags/lib/sensitivityQueries";
import { useLibraries } from "@/features/library/lib/libraries";
import { useLocalPref } from "@/hooks/useLocalPref";
import {
  newEvents,
  compactNoticeOf,
  noticeOf,
  systemNotificationsSupported,
  type ActivityEvent,
  type ActivityEvents,
  type EventMark,
  type Notice,
} from "@/features/activity/lib/notifications";
import type { SensitivityState } from "@/features/tags/lib/sensitivity";
import { TAG_SAMPLES_KEY } from "@/features/tags/lib/tagSamples";
import { IMAGE_DOC_PREFIX, invalidateFeeds } from "@/features/images/lib/feedCache";

import { batchInView, runInView, runNoticeKey } from "@/features/generate/lib/runInView";
import { ACTIVE_RUN_KEY, RUNS_KEY, RUN_VIEWS_KEY } from "@/features/generate/lib/generateKeys";

export const BACKGROUND_TASKS_KEY = ["activity"] as const;
const BUSY_MS = 1500;
const IDLE_MS = 5000;
// After an AI job the server answers the tag views from the old ones while
// one rebuild replaces them (seconds on a large library): ask again then, and
// once more later for a slow rebuild.
const TAG_REBUILD_MS = [6000, 20000];

/** The experiment or calibration that hasn't ended. */
type GoingRun = { id: string; kind: "experiment" | "sweep"; state: "running" | "waiting" | "paused" | "stopping"; thread: string | null };
type Activity = { items: BackgroundTask[]; ended: EndedCounts; events?: ActivityEvents; run?: GoingRun | null };

// Defaults for a reply without them (an older backend).
async function fetchActivity(signal?: AbortSignal): Promise<Activity> {
  const r = await api<Partial<Activity>>("/api/v1/background", { signal });
  return { items: Array.isArray(r?.items) ? r.items : [], ended: r?.ended ?? {}, events: r?.events, run: r?.run };
}

const pollMs = (q: { state: { data?: Activity } }) => (q.state.data?.items.length ? BUSY_MS : IDLE_MS);

function useActivity<T>(select: (a: Activity) => T, { background = false }: { background?: boolean } = {}) {
  return useQuery({
    queryKey: BACKGROUND_TASKS_KEY,
    queryFn: ({ signal }) => fetchActivity(signal),
    refetchInterval: pollMs,
    // Polls on in a hidden tab only for a reader that must (system
    // notifications); the browser still slows its timers there.
    refetchIntervalInBackground: background,
    // As fresh as the poll keeps it: a reader mounting (each image view
    // step mounts some) reuses the last answer instead of asking again.
    // Invalidations still refetch at once.
    staleTime: pollMs,
    select,
  });
}

const selectItems = (a: Activity) => a.items;
const selectAll = (a: Activity) => a;
const selectRun = (a: Activity) => a.run ?? null;

/** What the server is doing in the background; fast polls while busy. Any
 * number of readers share the one poll. */
export function useBackgroundTasks() {
  return useActivity(selectItems);
}

/** The run going on, if any, also while it waits for the user. */
export function useGoingRun() {
  return useActivity(selectRun).data ?? null;
}

/** Work that changes the library list when it starts or ends. */
const LIBRARY_WORK = ["scan", "delete", "fold"];

/**
 * Mounted once (App): when background work ends, the data it changed is
 * refetched wherever it's shown, whichever page started it or is open now.
 */
export function useRefreshOnFinish() {
  const qc = useQueryClient();
  const { data } = useActivity(selectAll);
  const prev = useRef<Activity | null>(null);
  const runMark = useRef<EventMark | null>(null);
  const again = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => again.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!data) return;
    const before = prev.current;
    prev.current = data;
    const { mark, fresh } = newEvents(runMark.current, data.events);
    runMark.current = mark;
    if (fresh.some(e => e.kind === "run")) void qc.invalidateQueries({ queryKey: RUNS_KEY });
    if (!before) return;
    const started = startedKinds(before.items, data.items);
    const ended = endedKinds(before.ended, data.ended);
    if (started.has("generate") || ended.has("generate")) void qc.invalidateQueries({ queryKey: ACTIVE_RUN_KEY });
    // Which models are new: just here, or used now.
    const made = (a: Activity) => a.items.some((t) => t.kind === "generate");
    if (ended.has("civitai_download") || (made(before) && !made(data))) void qc.invalidateQueries({ queryKey: PROFILES_KEY });
    if (ended.has("civitai_download")) {
      void qc.invalidateQueries({ queryKey: MODELS_KEY });
      void qc.invalidateQueries({ queryKey: MODEL_NAMES_KEY });
      void qc.invalidateQueries({ queryKey: ["civitai"] });
    }
    // A file goes by another name now: anything may name it.
    if (ended.has("model_rename")) void qc.invalidateQueries();
    const any = (kinds: string[]) => kinds.some((k) => started.has(k) || ended.has(k));
    if (any(LIBRARY_WORK)) {
      void qc.invalidateQueries({ queryKey: LIBRARIES_KEY });
    }
    if (LIBRARY_WORK.some((k) => ended.has(k))) {
      // A scan, delete or fold changed which images exist: every image cache
      // refetches (tag counts included), on whatever page is open. `ended`
      // counts, so work that started and ended between polls, or while the
      // tab was hidden, still shows up here.
      invalidateFeeds(qc);
      void qc.invalidateQueries({ queryKey: TAG_SAMPLES_KEY });
    }
    if (ended.has("ai_job")) {
      void qc.invalidateQueries({ queryKey: RUN_VIEWS_KEY });
      // The open image's doc (ImageView) and every cached one: their tags changed.
      void qc.invalidateQueries({ queryKey: IMAGE_DOC_PREFIX });
      void qc.invalidateQueries({ queryKey: AI_COVERAGE_KEY });
      void qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
      // Tagging gave hidden images a level: under the sensitivity filter some
      // now show, so the lists refetch (once, at the end: mid-job they would
      // pop in among older images and shift the grid). With the filter off
      // nothing moved, and an image's own one-image run shouldn't refetch
      // every loaded gallery page either: the server counts the runs that
      // may have (many images, or the hidden ones) as "ai_job_bulk".
      void qc.invalidateQueries({ queryKey: SENSITIVITY_KEY });
      const filtered = !!qc.getQueryData<SensitivityState>(SENSITIVITY_KEY)?.max_level;
      if (filtered && ended.has("ai_job_bulk")) invalidateFeeds(qc);
      // A small run can still bring an image into view: the tab counts are cheap.
      else if (filtered) void qc.invalidateQueries({ queryKey: LIBRARY_SHOWN_KEY });
    }
    if (ended.has("reproject")) {
      // Prompt tags were re-derived: the open image and the gallery show them.
      void qc.invalidateQueries({ queryKey: IMAGE_DOC_PREFIX });
      invalidateFeeds(qc);
      void qc.invalidateQueries({ queryKey: TAG_SAMPLES_KEY });
    }
    if (ended.has("likeness_download")) void qc.invalidateQueries({ queryKey: LIKENESS_MODEL_KEY });
    if (ended.has("outline_download")) {
      // An insight open now swaps its soft window for the real outline.
      void qc.invalidateQueries({ queryKey: OUTLINE_MODEL_KEY });
      void qc.invalidateQueries({ queryKey: llmKeys.outlines });
    }
    // Library work's and a reprojection's tag refresh is in invalidateFeeds above.
    if (["ai_job", "faces", "face_download"].some((k) => ended.has(k))) {
      const refreshTags = () => {
        void qc.invalidateQueries({ queryKey: TAGS_KEY });
        void qc.invalidateQueries({ queryKey: TAG_SAMPLES_KEY });
      };
      refreshTags();
      if (ended.has("ai_job")) {
        again.current.forEach(clearTimeout);
        again.current = TAG_REBUILD_MS.map((ms) => setTimeout(refreshTags, ms));
      }
    }
  }, [data, qc]);
}

/** On this device: a toast when work someone waits on finishes, and a
 * system notification for it while Moiré's tab is hidden (lib/localPref.ts). */
export const NOTIFY_TOASTS_PREF = "moire.notify.toasts";
export const NOTIFY_SYSTEM_PREF = "moire.notify.system";

const selectEvents = (a: Activity) => a.events;

/** `notice` as a system notification (`tag`: two open tabs show it once);
 * false when the browser refuses (Chrome on Android allows them only through
 * a service worker, and throws here), so the caller toasts instead. */
function showSystem(notice: Notice, tag: string, navigate: (href: string) => void): boolean {
  try {
    const shown = new Notification(notice.title, { body: notice.systemBody, tag });
    shown.onclick = () => {
      window.focus();
      navigate(notice.href);
      shown.close();
    };
    return true;
  } catch {
    return false;
  }
}

/**
 * Mounted once (beside useRefreshOnFinish): when work someone waits on
 * finishes (a scan they started, AI tagging, a generate batch), a toast says
 * so while the tab is looked at, a system notification while it is hidden or
 * its window unfocused (if turned on and allowed). Clicking either opens
 * where the result is.
 */
export function useActivityNotifications() {
  const navigate = useNavigate();
  const { push } = useToast();
  const [toasts] = useLocalPref(NOTIFY_TOASTS_PREF, true);
  const [system] = useLocalPref(NOTIFY_SYSTEM_PREF, false);
  const systemOn = system && systemNotificationsSupported() && Notification.permission === "granted";
  const { data } = useActivity(selectEvents, { background: systemOn });
  const { data: libraries } = useLibraries({ poll: false });
  // Loaded here too: a page without the header (an image opened by link)
  // may not have asked for it.
  const { data: sensitivity } = useSensitivity();
  const mark = useRef<EventMark | null>(null);
  useEffect(() => {
    const { mark: next, fresh } = newEvents(mark.current, data);
    mark.current = next;
    if (!next) return;
    const libraryName = (id: string) => libraries?.find((l) => l._id === id)?.name;
    // Under the sensitivity filter the toast leaves out what the system
    // notification does (a batch's name can hold prompt words), and does so
    // until the setting is known.
    const filtered = sensitivity ? !!sensitivity.max_level : true;
    // Not looked at: hidden, or a window behind another (the browser calls
    // that visible on some desktops).
    const away = document.visibilityState === "hidden" || !document.hasFocus();
    for (const e of fresh) {
      const notice = noticeOf(e, libraryName);
      if (away && systemOn && showSystem(notice, `moire-${next.boot}-${e.seq}`, navigate)) continue;
      // On the screen already: the card says it, and the toast would cover it.
      if (e.kind === "run" && runInView(e.run_id)) continue;
      if (e.kind === "generate" && !e.failed && batchInView(e.batch_id)) continue;
      if (toasts) {
        const phone = window.matchMedia(PHONE).matches;
        const brief = compactNoticeOf(e, window.location.pathname, phone);
        push(brief?.body ?? (filtered ? notice.systemBody : notice.body), {
          key: e.kind === "run" ? runNoticeKey(e.run_id) : undefined,
          compact: !!brief,
          durationMs: brief?.durationMs,
          title: notice.title,
          icon: createElement(noticeIcon(e.kind, notice.type === "error"), { size: 15, "aria-hidden": true }),
          type: notice.type,
          action: { label: "Open", onClick: () => navigate(notice.href) },
        });
      }
    }
  }, [data, libraries, sensitivity, systemOn, toasts, push, navigate]);
}

/** A finished-work notification's icon: the section it comes from, as the
 * sidebar draws it, or a warning when it went wrong. */
function noticeIcon(kind: ActivityEvent["kind"], failed: boolean): LucideIcon {
  return failed ? AlertTriangle : kind === "scan" ? FolderOpen : kind === "ai_job" ? Sparkles : Wand2;
}

/** Cancel an AI job from anywhere it shows (the activity list, a banner);
 * the activity poll is asked again at once so it drops out. */
export function useCancelAiJob() {
  const qc = useQueryClient();
  const { push } = useToast();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const cancel = useCallback(
    async (jobId: string) => {
      setCancelling(jobId);
      try {
        const r = await postAiJobCancel(jobId);
        if (r.auto_tag_off) {
          push(cancelJobMessage(true, true)[0], "success");
          void qc.invalidateQueries({ queryKey: AI_STATUS_KEY });
        }
      } catch (e) {
        push(`Couldn't cancel AI tagging: ${errorText(e)}`, "error");
      } finally {
        setCancelling(null);
        void qc.invalidateQueries({ queryKey: BACKGROUND_TASKS_KEY });
      }
    },
    [qc, push],
  );
  return { cancel, cancelling };
}
