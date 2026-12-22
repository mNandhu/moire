import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { setQuarantine } from "./imageMutations";
import { recordTriage, TRIAGE_LIMIT } from "./triageHistory";
import { sendTriage } from "./triageImage";
import { undoneText, undoTriage } from "./triageUndo";

vi.mock("./imageMutations", () => ({ setScore: vi.fn(), setQuarantine: vi.fn() }));

/** The server: which images are quarantined. */
let out: Set<string>;
beforeEach(() => {
  out = new Set();
  vi.mocked(setQuarantine).mockReset().mockImplementation(async (id, to, expected) => {
    const previous = out.has(id);
    if (expected !== undefined && expected !== previous) throw new ApiError("changed", 409);
    if (to) out.add(id);
    else out.delete(id);
    return { previous };
  });
});
const quarantine = (qc: QueryClient, ids: string[]) =>
  recordTriage(qc, "quarantine", () => Promise.all(ids.map((id) => sendTriage(qc, "quarantine", id, 1))));

describe("undoing a selection's quarantine", () => {
  it("restores in one press the images it took out, not one that was out before", async () => {
    const qc = new QueryClient();
    out.add("L:b.png");
    await quarantine(qc, ["L:a.png", "L:b.png", "L:c.png"]);
    const res = (await undoTriage(qc))!;
    expect([...out]).toEqual(["L:b.png"]);
    expect(undoneText(res)).toBe("Undone: 2 images out of quarantine");
    expect(await undoTriage(qc)).toBeNull();
  });

  it("leaves alone what changed since, and keeps what it could not write", async () => {
    const qc = new QueryClient();
    await quarantine(qc, ["L:a.png", "L:b.png", "L:c.png"]);
    out.delete("L:a.png");
    const server = vi.mocked(setQuarantine).getMockImplementation()!;
    vi.mocked(setQuarantine).mockImplementation(async (id, ...rest) => {
      if (id === "L:c.png") throw new Error("down");
      return server(id, ...rest);
    });
    const res = (await undoTriage(qc))!;
    expect([res.undone, res.skipped, res.failed].map((l) => l.map((c) => c.id))).toEqual([["L:b.png"], ["L:a.png"], ["L:c.png"]]);
    expect(undoneText(res)).toBe("Undone: b.png out of quarantine, 1 changed since");
    vi.mocked(setQuarantine).mockImplementation(server);
    await undoTriage(qc);
    expect([...out]).toEqual([]);
  });

  it("is no step when nothing changed, and the oldest steps are let go", async () => {
    const qc = new QueryClient();
    out.add("L:x.png");
    await quarantine(qc, ["L:x.png"]);
    expect(await undoTriage(qc)).toBeNull();
    for (let i = 0; i <= TRIAGE_LIMIT; i++) await quarantine(qc, [`L:${i}`]);
    for (let i = 0; i < TRIAGE_LIMIT; i++) await undoTriage(qc);
    expect([...out]).toEqual(["L:x.png", "L:0"]);
    expect(await undoTriage(qc)).toBeNull();
  });
});
