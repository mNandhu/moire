import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { feedItem, imageDetail } from "@/test/images";
import { fetchImage } from "./imageApi";
import { setScore } from "./imageMutations";
import { pressedScore, pressScore } from "./triageImage";

vi.mock("./imageMutations", () => ({ setScore: vi.fn(), setQuarantine: vi.fn() }));
vi.mock("./imageApi", async (orig) => ({ ...(await orig<object>()), fetchImage: vi.fn() }));

const KEY = ["images", 60, {}];

function client(score: number | null) {
  const qc = new QueryClient();
  qc.setQueryData(KEY, { pages: [{ items: [feedItem({ _id: "a", score }), feedItem({ _id: "b" })], next: null }], pageParams: [null] });
  return qc;
}
const scoreOf = (qc: QueryClient, id = "a") =>
  (qc.getQueryData(KEY) as { pages: { items: { _id: string; score: number | null }[] }[] }).pages[0].items.find((d) => d._id === id)
    ?.score;
/** Writes the test answers by hand, in any order. */
function heldWrites() {
  const calls: { score: number; ok: () => void; fail: () => void }[] = [];
  vi.mocked(setScore).mockImplementation(
    (_id, score) => new Promise((ok, no) => calls.push({ score, ok: () => ok({ previous: 0 }), fail: () => no(new Error("down")) })),
  );
  return calls;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => vi.resetAllMocks());

it("a digit sets its score, and clears it where it is the score already", () => {
  expect([pressedScore(null, 3), pressedScore(2, 3), pressedScore(3, 3), pressedScore(3, 0), pressedScore(0, 0)]).toEqual([3, 3, 0, 0, 0]);
});

describe("pressScore", () => {
  it("counts a second press from the first, before anything has shown", async () => {
    const qc = client(null);
    const calls = heldWrites();
    expect(pressScore(qc, "a", null, 4).score).toBe(4);
    expect(pressScore(qc, "a", null, 4).score).toBe(0);
    await settle();
    expect(scoreOf(qc)).toBe(0);
    // One at a time: a slow first answer can't land over the second.
    expect(calls.map((c) => c.score)).toEqual([4]);
    calls[0].ok();
    await settle();
    expect(calls.map((c) => c.score)).toEqual([4, 0]);
    expect(scoreOf(qc)).toBe(0);
    calls[1].ok();
    await settle();
    expect(scoreOf(qc)).toBe(0);
    expect(scoreOf(qc, "b")).toBeNull();
  });

  it("goes back to what the server has when the write fails", async () => {
    const qc = client(2);
    const calls = heldWrites();
    // Scored elsewhere since this list was read.
    vi.mocked(fetchImage).mockResolvedValue(imageDetail({ _id: "a", score: 5 }));
    const { done } = pressScore(qc, "a", 2, 3);
    await settle();
    expect(scoreOf(qc)).toBe(3);
    calls[0].fail();
    await expect(done).rejects.toThrow("down");
    await settle();
    expect(scoreOf(qc)).toBe(5);
  });

  it("a failed press leaves a later one standing", async () => {
    const qc = client(null);
    const calls = heldWrites();
    vi.mocked(fetchImage).mockResolvedValue(imageDetail({ _id: "a", score: null }));
    const first = pressScore(qc, "a", null, 2).done.catch(() => "failed");
    pressScore(qc, "a", null, 5);
    await settle();
    calls[0].fail();
    expect(await first).toBe("failed");
    await settle();
    expect(scoreOf(qc)).toBe(5);
    calls[1].ok();
    await settle();
    expect(scoreOf(qc)).toBe(5);
  });
});
