// Notifications: finished work someone waits on (a scan they started, an AI
// tagging run, a generate batch), as the server announces it in the activity
// poll (`events`, services/activity.announce), worded for a toast or a system
// notification. Pure.

type Base = { seq: number; at: number; status: "done" | "error" };

export type ActivityEvent =
  | (Base & { kind: "scan"; library_id: string; images?: number; added?: number; failed?: number })
  | (Base & { kind: "ai_job"; job_id: string; done: number; failed: number; total: number })
  | (Base & { kind: "generate"; batch_id: number; name: string; images: number; failed: number })
  | (Base & { kind: "run"; run_id: string; run_kind: "sweep" | "experiment"; thread: string | null; state: string; reason: string | null });

/** GET /background `events`: the newest kept, the count, and the server's run. */
export type ActivityEvents = { boot: string; seq: number; items: ActivityEvent[] };

/** How far this page has read: the server's run and the last seq seen. */
export type EventMark = { boot: string; seq: number };

/**
 * The events since `mark`, and the new mark. The first answer (no mark yet)
 * only sets the mark: what ended before this page looked was not waited on
 * here. A restarted server's (another `boot`) are all new: the page was
 * watching while it came back. Pure.
 */
export function newEvents(mark: EventMark | null, events: ActivityEvents | undefined): { mark: EventMark | null; fresh: ActivityEvent[] } {
  if (!events) return { mark, fresh: [] };
  const next = { boot: events.boot, seq: events.seq };
  if (!mark) return { mark: next, fresh: [] };
  const since = mark.boot === events.boot ? mark.seq : 0;
  return { mark: next, fresh: events.items.filter((e) => e.seq > since) };
}

export type Notice = {
  title: string;
  /** The toast's and the system notification's text. */
  body: string;
  /** For the system notification, which shows outside the app (and its
   * sensitivity filter), and for the toast while that filter is on: without
   * the batch's name, which can hold character, outfit and prompt words. */
  systemBody: string;
  /** Where clicking it leads. */
  href: string;
  type: "success" | "error";
};

const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** What a run says of itself where it stopped: at its end, or when it needs
 * the user. Never its goal: those are the user's own words. */
const RUN_SAYS: Record<string, string> = {
  approve: "The next change needs your OK.",
  pick: "The images are ready to pick from.",
  unsure: "It can't tell which image is closer.",
  no_vision: "It needs you to judge an image.",
  no_sharing: "It needs you to judge an image.",
  restart: "Moiré restarted.",
  failures: "Two images failed in a row.",
  stalled: "The experiment needs your attention.",
  provider: "The model or its permissions changed.",
  comfyui: "Check the run for ComfyUI's status.",
  outside: "The next change isn't allowed.",
  budget: "Its images are used up.",
  time: "Its time limit is up.",
  stopped: "ComfyUI may still be making the last image.",
  error: "It ended with an error.",
};

/** `e` worded; `libraryName` names a library by id. Pure. */
export function noticeOf(e: ActivityEvent, libraryName: (id: string) => string | undefined): Notice {
  const type = e.status === "done" ? "success" : "error";
  switch (e.kind) {
    case "scan": {
      const lib = libraryName(e.library_id) ?? "A library";
      if (e.status === "error") {
        const body = `${lib} could not be scanned.`;
        return { title: "Scan failed", body, systemBody: body, href: "/libraries", type };
      }
      const added = e.added ?? 0;
      const found =
        added > 0 ? `${n(added, "new image")} added.` : added < 0 ? `${n(-added, "image")} removed.` : "No new images found.";
      const unread = e.failed ? ` ${n(e.failed, "file")} could not be read.` : "";
      const body = `${lib}: ${found}${unread}`;
      return {
        title: e.failed ? "Scan completed with errors" : "Scan complete",
        body,
        systemBody: body,
        href: "/libraries",
        type: e.failed ? "error" : type,
      };
    }
    case "ai_job": {
      // `done` counts the images tagged, `failed` the rest.
      const body = e.failed
        ? `${n(e.done, "image")} tagged; ${e.failed.toLocaleString()} failed.`
        : `${n(e.done, "image")} tagged.`;
      return {
        title: e.failed ? "AI tagging completed with errors" : "AI tagging complete",
        body,
        systemBody: body,
        href: "/ai-tagging",
        type,
      };
    }
    case "generate": {
      const made = `${n(e.images, "image")} generated`;
      const counts = e.failed ? `${made}; ${n(e.failed, "request")} failed.` : `${made}.`;
      return {
        title: e.failed ? "Generation completed with errors" : "Generation complete",
        body: `${e.name}: ${counts}`,
        systemBody: `Batch ${e.batch_id}: ${counts}`,
        href: `/generations/${e.batch_id}`,
        type,
      };
    }
    case "run": {
      const what = e.run_kind === "sweep" ? "Calibration" : "Experiment";
      const body = RUN_SAYS[e.reason ?? ""] ?? (e.state === "ended" ? "Its images are in." : "Open it to go on.");
      return {
        title: `${what} ${e.reason === "stopped" ? "stopped" : e.state === "ended" ? "finished" : e.state === "paused" ? "paused" : "needs you"}`,
        body,
        systemBody: body,
        href: `/generate?${e.thread ? `mode=conversation&thread=${encodeURIComponent(e.thread)}&` : ""}run=${encodeURIComponent(e.run_id)}`,
        type,
      };
    }
  }
}

/** Whether this page can show system notifications at all: the browser has
 * them and the page is a secure one (https, or localhost). */
export function systemNotificationsSupported(win: { isSecureContext?: boolean; Notification?: unknown } = globalThis): boolean {
  return !!win.isSecureContext && typeof win.Notification === "function";
}

/** A batch that went well, said briefly over Generate's chat on a phone: the
 * count alone, and not for long. Null for every other notification. */
export function compactNoticeOf(e: ActivityEvent, path: string, phone: boolean): { body: string; durationMs: number } | null {
  if (e.kind !== "generate" || e.failed || !phone || path !== "/generate") return null;
  return { body: n(e.images, "image"), durationMs: 4000 };
}
