import { describe, it, expect } from "vitest";
import { unknownAiJob, describeTask, endedKinds, startedKinds, taskPct, type BackgroundTask } from "./backgroundTasks";

const names = (id: string) => ({ A: "sdxl" })[id];

describe("describeTask", () => {
  it("words a scan by its library, waiting until it has counted files", () => {
    expect(describeTask({ key: "s", kind: "scan", library_id: "A", done: 0, total: null }, names)).toEqual({
      title: "Scanning sdxl",
      detail: "Waiting to start",
      pct: null,
    });
    expect(describeTask({ key: "s", kind: "scan", library_id: "A", done: 25, total: 100 }, names)).toEqual({
      title: "Scanning sdxl",
      detail: "25 of 100 files",
      pct: 25,
    });
  });

  it("counts a download in MB", () => {
    const t: BackgroundTask = { key: "d", kind: "model_download", unit: "bytes", done: 50 * 1024 * 1024, total: 200 * 1024 * 1024 };
    expect(describeTask(t)).toMatchObject({ detail: "50 of 200 MB", pct: 25 });
  });

  it("says which model comes from CivitAI, and how much of it", () => {
    const MB = 1024 * 1024;
    const t: BackgroundTask = { key: "civitai:1", kind: "civitai_download", name: "Harbour ink", unit: "bytes" };
    expect(describeTask({ ...t, done: 31 * MB, total: 49 * MB })).toEqual({ title: "Downloading Harbour ink", detail: "31 of 49 MB", pct: 63 });
    expect(describeTask({ ...t, done: 0, total: null })).toMatchObject({ detail: null, pct: null });
  });

  it("tells an AI job waiting on the model from one tagging", () => {
    expect(describeTask({ key: "a", kind: "ai_job", phase: "model", done: 0, total: 1 }).detail).toBe(
      "Waiting for model",
    );
    expect(describeTask({ key: "a", kind: "ai_job", phase: "tagging", status: "running", done: 1, total: 4 }).detail).toBe(
      "1 of 4 images",
    );
    expect(describeTask({ key: "a", kind: "ai_job", status: "running", done: 10, total: 100, eta_s: 180 }).detail).toBe(
      "10 of 100 images · 3 min left",
    );
  });

  it("adds the time left on the generation queue when it's known", () => {
    expect(describeTask({ key: "g", kind: "generate", total: 2, eta_s: 148 }).detail).toBe(
      "2 in the ComfyUI queue · about 2m 30s left",
    );
    expect(describeTask({ key: "g", kind: "generate", total: 2 }).detail).toBe("2 in the ComfyUI queue");
  });

  it("names an unknown library generically", () => {
    expect(describeTask({ key: "x", kind: "delete", library_id: "Z" }, names).title).toBe("Deleting a library");
  });
});

it("names the optional model that downloads", () => {
  expect(describeTask({ key: "o", kind: "outline_download", done: 10, total: 40 })).toMatchObject({
    title: "Downloading the outline model",
    pct: 25,
  });
  expect(describeTask({ key: "l", kind: "likeness_download" }).title).toBe("Downloading the likeness model");
});

it("never reads past 100%", () => {
  expect(taskPct({ done: 12, total: 10 })).toBe(100);
  expect(taskPct({ done: 1, total: 0 })).toBeNull();
});

it("finds work that ended, even work no poll saw running", () => {
  expect([...endedKinds({ scan: 2, ai_job: 1 }, { scan: 2, ai_job: 2 })]).toEqual(["ai_job"]);
  expect([...endedKinds({}, { delete: 1 })]).toEqual(["delete"]);
  expect(endedKinds({ scan: 1 }, { scan: 1 }).size).toBe(0);
  // A restarted server counts from zero again.
  expect([...endedKinds({ scan: 5 }, { scan: 0 })]).toEqual(["scan"]);
});

it("finds the kinds of work that just started", () => {
  const a = { key: "scan:A", kind: "scan" };
  const b = { key: "ai:1", kind: "ai_job" };
  expect([...startedKinds([a], [a, b])]).toEqual(["ai_job"]);
  expect(startedKinds([a, b], [a]).size).toBe(0);
});

describe("unknownAiJob", () => {
  const job = (id: string, scope?: string): BackgroundTask => ({ key: `ai:${id}`, kind: "ai_job", job_id: id, total: 50, done: 0, scope });

  it("is null with no AI job running", () => {
    expect(unknownAiJob(undefined)).toBeNull();
    expect(unknownAiJob([{ key: "s", kind: "scan", total: 10, scope: "unknown" }])).toBeNull();
  });

  it("ignores AI jobs queued for anything else", () => {
    expect(unknownAiJob([job("library")])).toBeNull();
  });

  it("finds the job queued for the unknown images", () => {
    expect(unknownAiJob([job("library"), job("hidden", "unknown")])?.job_id).toBe("hidden");
  });
});

