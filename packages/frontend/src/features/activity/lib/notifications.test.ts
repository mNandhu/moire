import { describe, expect, it } from "vitest";
import { compactNoticeOf, newEvents, noticeOf, systemNotificationsSupported, type ActivityEvent, type ActivityEvents } from "./notifications";

const scan = (seq: number, over: Partial<ActivityEvent> = {}): ActivityEvent =>
  ({ seq, at: 0, kind: "scan", status: "done", library_id: "L1", images: 10, added: 3, failed: 0, ...over }) as ActivityEvent;
const events = (boot: string, items: ActivityEvent[]): ActivityEvents => ({ boot, seq: items[items.length - 1]?.seq ?? 0, items });
const libs = (id: string) => (id === "L1" ? "Portraits" : undefined);

describe("newEvents", () => {
  it("only marks where it starts: what ended before wasn't waited on here", () => {
    const first = newEvents(null, events("a", [scan(1), scan(2)]));
    expect(first).toEqual({ mark: { boot: "a", seq: 2 }, fresh: [] });
  });

  it("gives what came since the mark", () => {
    const { fresh, mark } = newEvents({ boot: "a", seq: 1 }, events("a", [scan(1), scan(2), scan(3)]));
    expect(fresh.map((e) => e.seq)).toEqual([2, 3]);
    expect(mark).toEqual({ boot: "a", seq: 3 });
  });

  it("gives all a restarted server has: the page was watching", () => {
    const { mark, fresh } = newEvents({ boot: "a", seq: 9 }, events("b", [scan(1)]));
    expect(mark).toEqual({ boot: "b", seq: 1 });
    expect(fresh.map((e) => e.seq)).toEqual([1]);
  });

  it("keeps the mark while there is no answer", () => {
    expect(newEvents({ boot: "a", seq: 1 }, undefined)).toEqual({ mark: { boot: "a", seq: 1 }, fresh: [] });
  });
});

describe("noticeOf", () => {
  it("words a scan by its library and what it added", () => {
    expect(noticeOf(scan(1), libs)).toMatchObject({ title: "Scan complete", body: "Portraits: 3 new images added.", href: "/libraries", type: "success" });
    expect(noticeOf(scan(1, { added: 0 }), libs).body).toBe("Portraits: No new images found.");
    expect(noticeOf(scan(1, { added: 1, failed: 2 } as Partial<ActivityEvent>), libs)).toMatchObject({
      title: "Scan completed with errors",
      body: "Portraits: 1 new image added. 2 files could not be read.",
      type: "error",
    });
    expect(noticeOf(scan(1, { status: "error", library_id: "gone" }), libs)).toMatchObject({ title: "Scan failed", body: "A library could not be scanned." });
  });

  it("words an AI tagging run", () => {
    const run = { seq: 1, at: 0, kind: "ai_job", job_id: "j", total: 5, done: 5, failed: 0, status: "done" } as const;
    expect(noticeOf(run, libs)).toMatchObject({ title: "AI tagging complete", body: "5 images tagged.", href: "/ai-tagging" });
    expect(noticeOf({ ...run, done: 4, failed: 1, status: "error" }, libs)).toMatchObject({
      title: "AI tagging completed with errors",
      body: "4 images tagged; 1 failed.",
      type: "error",
    });
  });

  it("says a run finished, paused or needs you, and opens it", () => {
    const run = { seq: 1, at: 0, kind: "run", run_id: "r1", run_kind: "experiment", thread: "t1", state: "ended", reason: "budget", status: "done" } as const;
    expect(noticeOf(run, libs)).toMatchObject({ title: "Experiment finished", body: "Its images are used up.", href: "/generate?mode=conversation&thread=t1&run=r1" });
    expect(noticeOf({ ...run, state: "waiting", reason: "approve" }, libs).title).toBe("Experiment needs you");
    expect(noticeOf({ ...run, state: "paused", reason: "comfyui" }, libs)).toMatchObject({ title: "Experiment paused", body: "Check the run for ComfyUI's status." });
    expect(noticeOf({ ...run, reason: "stopped" }, libs)).toMatchObject({ title: "Experiment stopped", body: "ComfyUI may still be making the last image." });
    // A calibration outside any conversation, and a reason it doesn't know.
    expect(noticeOf({ ...run, run_kind: "sweep", thread: null, reason: null }, libs)).toMatchObject({ title: "Calibration finished", body: "Its images are in.", href: "/generate?run=r1" });
  });

  it("names a batch in the app, and only by its number outside it", () => {
    const batch = { seq: 1, at: 0, kind: "generate", batch_id: 12, name: "Frieren, red dress", images: 8, failed: 0, status: "done" } as const;
    expect(noticeOf(batch, libs)).toMatchObject({
      title: "Generation complete",
      body: "Frieren, red dress: 8 images generated.",
      systemBody: "Batch 12: 8 images generated.",
      href: "/generations/12",
    });
    expect(noticeOf({ ...batch, images: 6, failed: 1, status: "error" }, libs)).toMatchObject({
      title: "Generation completed with errors",
      systemBody: "Batch 12: 6 images generated; 1 request failed.",
    });
  });
});

describe("systemNotificationsSupported", () => {
  it("needs the browser's notifications on a secure page", () => {
    const Notification = function () {};
    expect(systemNotificationsSupported({ isSecureContext: true, Notification })).toBe(true);
    expect(systemNotificationsSupported({ isSecureContext: false, Notification })).toBe(false);
    expect(systemNotificationsSupported({ isSecureContext: true })).toBe(false);
  });
});

describe("compactNoticeOf", () => {
  const made = { seq: 1, at: 0, kind: "generate", status: "done", batch_id: 1, name: "Garden", images: 2, failed: 0 } as ActivityEvent;

  it("shortens a batch that went well, over Generate on a phone", () => {
    expect(compactNoticeOf(made, "/generate", true)).toEqual({ body: "2 images", durationMs: 4000 });
  });

  it("leaves errors, other work, other pages and wide screens alone", () => {
    expect(compactNoticeOf({ ...made, failed: 1 } as ActivityEvent, "/generate", true)).toBeNull();
    expect(compactNoticeOf(scan(1), "/generate", true)).toBeNull();
    expect(compactNoticeOf(made, "/libraries", true)).toBeNull();
    expect(compactNoticeOf(made, "/generate", false)).toBeNull();
  });
});
