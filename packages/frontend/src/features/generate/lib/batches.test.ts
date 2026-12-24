import { describe, expect, it } from "vitest";
import type { BatchInputs } from "./generate";
import {
  batchCast,
  batchLine,
  batchRunTime,
  batchStats,
  lastSeedOf,
  coverAspect,
  dayLabel,
  isFailedSlot,
  isWaiting,
  noCover,
  rejectedIds,
  partRows,
  resultGrid,
  resultSlots,
  shownImages,
  slotWhy,
  scrubIndex,
  turnLabel,
  whenLabel,
} from "./batches";

describe("batch display", () => {
  it("summarizes images, failures and rejections", () => {
    expect(batchLine({ images: 8, kept: 8, failed: 0, arriving: 0 })).toBe("8 images");
    expect(batchLine({ images: 16, kept: 12, failed: 1, arriving: 0 })).toBe("16 images, 1 failed, 4 rejected");
    expect(batchLine({ images: 1, kept: 1, failed: 0, arriving: 0 })).toBe("1 image");
    // Not in the library yet is arriving, not rejected.
    expect(batchLine({ images: 1, kept: 0, failed: 0, arriving: 1 })).toBe("1 image");
  });
  it("calls a batch rejected only when none of it was kept", () => {
    expect(noCover({ images: 4, kept: 0, hidden: 0 })).toBe("rejected");
    // Past the sensitivity filter: kept, with nothing to show.
    expect(noCover({ images: 4, kept: 4, hidden: 4 })).toBe("hidden");
    expect(noCover({ images: 4, kept: 1, hidden: 1 })).toBe("hidden");
    expect(noCover({ images: 4, kept: 1, hidden: 0 })).toBeNull();
    expect(noCover({ images: 0, kept: 0, hidden: 0 })).toBeNull();
  });
  it("labels days", () => {
    const now = new Date(2026, 9, 20, 15, 0);
    const today = new Date(2026, 9, 20, 9, 30).getTime() / 1000;
    const yesterday = new Date(2026, 9, 19, 23, 0).getTime() / 1000;
    expect(dayLabel(today, now)).toBe("Today");
    expect(whenLabel(yesterday, now)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 9, 1).getTime() / 1000, now)).not.toBe("Today");
  });
});

describe("result grid", () => {
  const req = (state: string, outputs: number, images: number | null = 1) =>
    ({
      _id: Math.random(),
      state,
      images,
      outputs: Array.from({ length: outputs }, (_, i) => ({ idx: i })),
    }) as never;

  it("lays requests out as one flat list of cells", () => {
    const slots = resultSlots({ requests: [req("done", 2), req("running", 0, 2), req("failed", 0, 2), req("pending", 0)] });
    expect(slots.map((s) => s.kind)).toEqual(["image", "image", "waiting", "waiting", "failed", "waiting"]);
    expect(slots.map((s) => s.number)).toEqual([1, 1, 2, 2, 3, 4]);
    expect(slots.filter((s) => s.kind === "waiting").map((s) => (s as { first: boolean }).first)).toEqual([true, false, true]);
  });

  it("keeps a few images in one row and wraps more at four", () => {
    expect(resultGrid(1)).toEqual({ cols: 1, rows: 1 });
    expect(resultGrid(2)).toEqual({ cols: 2, rows: 1 });
    expect(resultGrid(8)).toEqual({ cols: 4, rows: 2 });
  });
});

describe("run time", () => {
  it("adds up timed requests and divides by their images", () => {
    const out = { idx: 0 } as never;
    const done = "done" as const;
    expect(batchRunTime([{ ran: null, outputs: [], state: "pending" }])).toBeNull();
    expect(
      batchRunTime([
        { ran: 10, outputs: [out, out], state: done },
        { ran: 6, outputs: [out], state: done },
        { ran: 30, outputs: [], state: "failed" },
        { ran: null, outputs: [], state: "pending" },
      ]),
    ).toEqual({ total: 46, perImage: 16 / 3, images: 3 });
    expect(batchRunTime([{ ran: 5, outputs: [], state: "failed" }])).toEqual({ total: 5, perImage: null, images: 0 });
  });
});

describe("batch covers", () => {
  it("take the batch's shape, within limits", () => {
    expect(coverAspect(832, 1216)).toBeCloseTo(832 / 1216);
    expect(coverAspect(1216, 832)).toBeCloseTo(1216 / 832);
    expect(coverAspect(1024, 1024)).toBe(1);
    expect(coverAspect(2048, 512)).toBe(3 / 2);
    expect(coverAspect(512, 2048)).toBe(2 / 3);
    expect(coverAspect(null, 1024)).toBe(3 / 4);
  });
  it("scrub across their images in strips", () => {
    expect(scrubIndex(0, 200, 4)).toBe(0);
    expect(scrubIndex(99, 200, 4)).toBe(1);
    expect(scrubIndex(199, 200, 4)).toBe(3);
    expect(scrubIndex(250, 200, 4)).toBe(3);
    expect(scrubIndex(-5, 200, 4)).toBe(0);
    expect(scrubIndex(120, 200, 1)).toBe(0);
  });
});

describe("isWaiting / turnLabel", () => {
  it("says when a batch that hasn't started yet starts", () => {
    const a = { running: false, finished: 0, starts_in: 150, done_in: 600 };
    expect(isWaiting(a)).toBe(true);
    expect(turnLabel(a)).toBe("starts in about 2m 30s");
    // Next up, or no number: nothing to say beyond Queued.
    expect(turnLabel({ ...a, starts_in: 0 })).toBeNull();
    expect(turnLabel({ ...a, starts_in: null })).toBeNull();
  });

  it("says when a started batch is done, its turns counted", () => {
    const a = { running: false, finished: 1, starts_in: 0, done_in: 600 };
    expect(isWaiting(a)).toBe(false);
    expect(turnLabel(a)).toBe("about 10m left");
    expect(isWaiting({ ...a, finished: 0, running: true })).toBe(false);
    expect(turnLabel({ ...a, done_in: null })).toBeNull();
  });
});

describe("batch page", () => {
  const req = (state: string, inLibrary: boolean[], ran: number | null = null) =>
    ({ state, ran, expected: null, elapsed: null, outputs: inLibrary.map((l, idx) => ({ idx, in_library: l })) }) as never;

  it("counts images, runs, failures and runs still going", () => {
    const s = batchStats({
      inputs: { per_request: 2 } as BatchInputs,
      requests: [req("done", [true, false], 10), req("failed", []), req("lost", []), req("running", []), req("pending", [])],
    });
    expect(s).toMatchObject({ images: 2, inLibrary: 1, runs: 5, perRun: 2, unfinished: 2, done: 3 });
    expect(s.failed.map((q) => q.state)).toEqual(["failed", "lost"]);
    expect(s.took).toEqual({ total: 10, perImage: 5, images: 2 });
  });

  it("brings back an older batch's one character", () => {
    const one = { tag: "a", label: "A", tags: ["a"], lora: null };
    expect(batchCast({ character: one })).toEqual([one]);
    expect(batchCast({ character: one, characters: [] })).toEqual([]);
    expect(batchCast({})).toEqual([]);
  });

  it("lists the layers' text, a prefix by its preset's name", () => {
    expect(
      partRows([
        { kind: "text", role: "prefix", label: "Quality", text: "masterpiece" },
        { kind: "character" },
        { kind: "text", role: "prompt", text: "swing" },
        { kind: "text", role: "style", text: " " },
        { kind: "text", role: "text", text: "extra" },
      ]),
    ).toEqual([
      { role: "prefix", label: "Prefix", value: "Quality" },
      { role: "prompt", label: "Prompt", value: "swing" },
    ]);
    expect(partRows([{ kind: "text", role: "prefix", label: "", text: "t" }])[0].value).toBe("t");
    expect(partRows(undefined)).toEqual([]);
  });
});

describe("shown images", () => {
  const out = (image_id: string, in_library = true, quarantined = false, hidden = false) => ({
    idx: 0, image_id, in_library, quarantined, hidden, thumb_url: in_library && !hidden ? `/t/${image_id}` : null, width: 2, height: 3,
  });
  const batch = (...reqs: { state: string; outs: ReturnType<typeof out>[] }[]) =>
    ({ requests: reqs.map((r, i) => ({ _id: i, state: r.state, images: 1, outputs: r.outs })) }) as never;

  it("lists the openable images of each batch in order, rejected ones too", () => {
    const older = batch({ state: "done", outs: [out("a"), out("b", true, true)] }, { state: "failed", outs: [] });
    const newer = batch({ state: "done", outs: [out("c"), out("d", false)] }, { state: "running", outs: [] });
    expect(shownImages([older, undefined, newer]).map((x) => x._id)).toEqual(["a", "b", "c"]);
    expect(shownImages([older])[0]).toEqual({ _id: "a", thumb_url: "/t/a", width: 2, height: 3 });
  });

  it("leaves out images the sensitivity filter hides", () => {
    const b = batch({ state: "done", outs: [out("a"), out("b", true, false, true)] });
    expect(shownImages([b]).map((x) => x._id)).toEqual(["a"]);
  });

  it("marks a hidden image's slot as hidden", () => {
    const b = batch({ state: "done", outs: [out("a"), out("b", true, false, true)] });
    expect(resultSlots(b).map(slotWhy)).toEqual(["missing", "hidden"]);
  });

  it("is empty when nothing has been made", () => {
    expect(shownImages([])).toEqual([]);
  });

  it("leaves out rejected images cleared from view, until restored", () => {
    const b = batch({ state: "done", outs: [out("a"), out("b", true, true)] });
    expect(shownImages([b], new Set(["a", "b"])).map((x) => x._id)).toEqual(["a"]);
    expect(rejectedIds([b, undefined])).toEqual(["b"]);
  });

  it("counts failed, lost and empty requests as failed, not cancelled ones", () => {
    const b = batch(
      { state: "failed", outs: [] },
      { state: "lost", outs: [] },
      { state: "done", outs: [] },
      { state: "cancelled", outs: [] },
      { state: "done", outs: [out("a")] },
    );
    expect(resultSlots(b).map(isFailedSlot)).toEqual([true, true, true, false, false]);
  });
});

describe("lastSeedOf", () => {
  const q = (seed: number, images: number) => ({ seed, outputs: Array(images).fill({}) as never[] });
  it("is the newest image's, or the first request's before there is one", () => {
    expect(lastSeedOf({ requests: [q(5, 0), q(9, 0)] })).toBe(5);
    expect(lastSeedOf({ requests: [q(5, 1), q(9, 2), q(7, 0)] })).toBe(9);
    expect(lastSeedOf({ requests: [] })).toBeNull();
  });
});
