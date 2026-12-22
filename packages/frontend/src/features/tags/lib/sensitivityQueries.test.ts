import { InfiniteQueryObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilterLevel } from "./sensitivity";
import { SENSITIVITY_KEY, setFilterLevel } from "./sensitivityQueries";

const url = (id: string) => `/api/v1/images/${id}/thumb?v=1`;

let qc: QueryClient;
let stop: (() => void)[];
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  stop = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => new Response(JSON.stringify({ ...JSON.parse(init.body as string) }), { status: 200 })),
  );
});
afterEach(() => {
  stop.forEach((f) => f());
  vi.unstubAllGlobals();
});

/** The filter at `level`, a feed on screen, a character list, an image left
 * open earlier and the generators, each re-read held until `land`. */
async function library(level: FilterLevel | null) {
  qc.setQueryData(SENSITIVITY_KEY, { max_level: level });
  let land!: () => void;
  const held = new Promise<void>((r) => (land = r));
  let first = true;
  const after = async <T,>(v: T) => {
    if (!first) await held;
    return v;
  };
  const feed = new InfiniteQueryObserver(qc, {
    queryKey: ["images", 60, {}],
    queryFn: () => after({ items: [{ _id: "a", thumb_url: url("a") }], next: null }),
    initialPageParam: null,
    getNextPageParam: () => undefined,
  });
  const people = new QueryObserver(qc, {
    queryKey: ["tags", "characters"],
    queryFn: () => after([{ tag: "x", best: [{ image: { thumb_url: url("b") } }] }]),
  });
  const generators = new QueryObserver(qc, { queryKey: ["generate", "generators"], queryFn: () => after([{ name: "g" }]) });
  stop.push(feed.subscribe(() => {}), people.subscribe(() => {}), generators.subscribe(() => {}));
  qc.setQueryData(["image", "a"], { _id: "a", thumb_url: url("a") });
  await vi.waitFor(() => expect(generators.getCurrentResult().data && feed.getCurrentResult().data && people.getCurrentResult().data).toBeTruthy());
  first = false;
  return {
    land,
    shown: () => ({
      feed: !!feed.getCurrentResult().data,
      people: !!people.getCurrentResult().data,
      open: !!qc.getQueryData(["image", "a"]),
      generators: !!generators.getCurrentResult().data,
    }),
  };
}

const ALL = { feed: true, people: true, open: true, generators: true };

describe("setFilterLevel", () => {
  it.each([
    [null, "questionable"],
    ["questionable", "general"],
  ] as const)("stricter (%s to %s) takes every image off the screen until it is read again", async (from, to) => {
    const lib = await library(from);
    expect(lib.shown()).toEqual(ALL);
    await setFilterLevel(qc, to);
    // What holds no image stays: a page needn't blank for it.
    expect(lib.shown()).toEqual({ feed: false, people: false, open: false, generators: true });
    lib.land();
    await vi.waitFor(() => expect(lib.shown()).toEqual({ ...ALL, open: false }));
  });

  it.each([
    ["general", "sensitive"],
    ["general", null],
  ] as const)("looser (%s to %s) keeps what is shown until the rest arrives", async (from, to) => {
    const lib = await library(from);
    await setFilterLevel(qc, to);
    expect(lib.shown()).toEqual(ALL);
    expect(qc.isFetching({ queryKey: ["images"] })).toBe(1);
    lib.land();
  });

  it("with the level before unknown, takes them off", async () => {
    const lib = await library(null);
    qc.removeQueries({ queryKey: SENSITIVITY_KEY });
    await setFilterLevel(qc, "sensitive");
    expect(lib.shown().feed).toBe(false);
    lib.land();
  });
});
