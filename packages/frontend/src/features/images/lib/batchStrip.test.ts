import { describe, expect, it } from "vitest";
import { batchFromOf, batchStripQuery, enterBatchState, inBatch, leaveBatch, foldBatches, batchCount, nestBatch, batchBlock, stripOf, standIn, groupKey } from "./batchStrip";

describe("stripOf", () => {
  it("is the Generation batch for a Moiré output, not the wider group", () => {
    // A second Queue press of the same prompt shares the group, not the batch.
    expect(stripOf(120, "g")).toEqual({ genBatch: 120 });
  });

  it("falls back to the group, else nothing", () => {
    expect(stripOf(null, "g")).toEqual({ groupId: "g" });
    expect(stripOf(undefined, null)).toBeNull();
    expect(stripOf(null, "")).toBeNull();
  });
});

describe("batchStripQuery", () => {
  it("narrows the viewer's scope to the batch", () => {
    expect(batchStripQuery({ genBatch: 7 }, "tags=cat")).toBe("tags=cat&group_id=batch%3A7");
    expect(batchStripQuery({ groupId: "g" }, "tags=cat")).toBe("tags=cat&group_id=g");
  });

  it("drops any batch the scope already names", () => {
    expect(batchStripQuery({ genBatch: 7 }, "gen_batch=3")).toBe("group_id=batch%3A7");
    // A group strip under a viewer opened from a batch strip: the group only.
    expect(batchStripQuery({ groupId: "g" }, "tags=cat&gen_batch=3")).toBe("tags=cat&group_id=g");
    expect(batchStripQuery({ genBatch: 7 }, "group_id=g")).toBe("group_id=batch%3A7");
  });

  it("reads the gallery's group, so an image two batches returned is in one strip", () => {
    // `gen_batch` lists what a batch returned, one it shares with a later
    // batch too: folding by that list would hide the later batch's tile.
    expect(batchStripQuery({ genBatch: 7 }, "group=1")).toBe("group=1&group_id=batch%3A7");
  });

  it("stays everything the batch returned where that is what's walked", () => {
    // Opened from the batch's Generation page.
    expect(batchStripQuery({ genBatch: 7 }, "tags=cat&gen_batch=7")).toBe("tags=cat&gen_batch=7");
  });
});

describe("inBatch", () => {
  it("matches the filter naming this batch", () => {
    expect(inBatch({ genBatch: 7 }, { genBatch: 7 })).toBe(true);
    expect(inBatch({ genBatch: 3 }, { genBatch: 7 })).toBe(false);
    expect(inBatch({ groupId: "g" }, { groupId: "g" })).toBe(true);
    expect(inBatch({ groupId: "g" }, { genBatch: 7 })).toBe(false);
    expect(inBatch({}, { groupId: "g" })).toBe(false);
  });
});

describe("entering and leaving a batch", () => {
  const from = { id: "lib:a.png", search: "tags=cat", context: "Top rated" };

  it("drops the context and remembers where it came from", () => {
    const state = enterBatchState({ backgroundLocation: "bg", context: "Top rated" }, from, false);
    expect(state).toEqual({ backgroundLocation: "bg", batchFrom: from });
    expect(batchFromOf(state)).toEqual(from);
  });

  it("keeps the first place it was entered from on a step within", () => {
    const first = enterBatchState({}, from, false);
    const again = enterBatchState(first, { id: "lib:b.png", search: "gen_batch=7" }, true);
    expect(batchFromOf(again)).toEqual(from);
  });

  it("leaves to the old query on the image on screen, context back", () => {
    const state = enterBatchState({ backgroundLocation: "bg", context: "Top rated" }, from, false);
    expect(leaveBatch(state, "lib:b.png")).toEqual({
      id: "lib:b.png",
      search: "tags=cat",
      state: { backgroundLocation: "bg", context: "Top rated" },
    });
  });

  it("goes back to the tile it was entered from in a grouped view", () => {
    const state = enterBatchState({}, { id: "lib:a.png", search: "group=1" }, false);
    expect(leaveBatch(state, "lib:b.png")?.id).toBe("lib:a.png");
    // Drilled into a group: members are listed, so it stays.
    const drilled = enterBatchState({}, { id: "lib:a.png", search: "group=1&group_id=g" }, false);
    expect(leaveBatch(drilled, "lib:b.png")?.id).toBe("lib:b.png");
  });

  it("has nowhere to leave to when opened on the batch", () => {
    expect(leaveBatch({ backgroundLocation: "bg" }, "lib:b.png")).toBeNull();
    expect(leaveBatch(null, "lib:b.png")).toBeNull();
  });
});

describe("foldBatches", () => {
  const of = (...xs: string[]) => xs.map((_id) => ({ _id }));
  const ids = (xs: readonly { _id: string }[]) => xs.map((x) => x._id).join(",");
  const b = (rep: string, ...xs: string[]) => ({ ids: xs, rep });

  it("folds each batch to its rep", () => {
    expect(ids(foldBatches(of("a", "x", "x2", "y", "y2", "z"), [b("x", "x", "x2"), b("y2", "y", "y2")]))).toBe("a,x,y2,z");
  });

  it("keeps the open image in place of its batch's rep", () => {
    expect(ids(foldBatches(of("a", "x", "x2"), [b("x", "x", "x2")], "x2"))).toBe("a,x2");
    expect(ids(foldBatches(of("a", "x", "x2"), [b("x", "x", "x2")], "a"))).toBe("a,x");
  });

  it("leaves a walk that is the batch alone", () => {
    expect(ids(foldBatches(of("x", "x2", "x3"), [b("x", "x", "x2", "x3")], "x2"))).toBe("x,x2,x3");
  });

  it("stands a batch not yet opened by its first image here", () => {
    expect(ids(foldBatches(of("a", "x2", "x", "b"), [b("", "x", "x2")]))).toBe("a,x2,b");
  });

  it("stands a batch whose rep is filtered out by its first image here", () => {
    expect(ids(foldBatches(of("a", "x2", "x3"), [b("x", "x", "x2", "x3")]))).toBe("a,x2");
  });
});

describe("batchCount", () => {
  it("counts the open image in, and caps the label at a read", () => {
    expect(batchCount(of2("a", "b"), "a")).toEqual({ n: 2, label: "2" });
    expect(batchCount(of2("b"), "a")).toEqual({ n: 2, label: "2" });
    expect(batchCount(of2(...Array.from({ length: 40 }, (_, i) => `m${i}`)), "m0").label).toBe("40+");
    expect(batchCount(undefined, "a").n).toBe(0);
  });
  function of2(...xs: string[]) {
    return xs.map((_id) => ({ _id }));
  }
});

describe("a page's own list across a batch", () => {
  it("is set aside going in and back coming out", () => {
    const steps = { name: "character", items: [] };
    const state = enterBatchState({ steps, backgroundLocation: "bg" }, { id: "a", search: "" }, false);
    expect(state.steps).toBeUndefined();
    expect(batchFromOf(state)?.steps).toBe(steps);
    expect(leaveBatch(state, "a")?.state).toEqual({ steps, backgroundLocation: "bg" });
  });
});

describe("the grouped view's list", () => {
  // One tile per batch: `x2` stands for x, x2, x3.
  const tile = (_id: string, group_id: string | null = null) => ({ _id, group_id, width: 1, height: 1, thumb_url: `/${_id}` });
  const list = [tile("a"), tile("x2", "batch:7"), tile("b")];
  const members = [tile("x"), tile("x2"), tile("x3")];
  const batch = { ids: ["x", "x2", "x3"], group: "batch:7", rep: "", members };
  const ids = (xs: readonly { _id: string }[]) => xs.map((x) => x._id).join();

  it("the open image takes its batch's place", () => {
    const got = standIn(list, batch, "x3");
    expect(ids(got)).toBe("a,x3,b");
    expect(got[1]).toMatchObject({ thumb_url: "/x3", group_id: "batch:7" });
    // Listed already, or its batch isn't: as it is.
    expect(standIn(list, batch, "x2")).toBe(list);
    expect(standIn([tile("a"), tile("b")], batch, "x3")).toHaveLength(2);
    // So the walk goes past the batch, not nowhere.
    expect(ids(foldBatches(got, [batch], "x3"))).toBe("a,x3,b");
  });

  it("knows the batch's tile by its group when it shows an image made since", () => {
    const newer = [tile("a"), tile("x0", "batch:7"), tile("b")];
    expect(ids(standIn(newer, batch, "x"))).toBe("a,x,b");
    expect(ids(nestBatch(newer, batch))).toBe("a,x,x2,x3,x0,b");
  });

  it("the batch opens out in the feed row around its one tile", () => {
    expect(ids(nestBatch(list, batch))).toBe("a,x,x2,x3,b");
  });

  it("keys a batch as its tile does", () => {
    expect([groupKey({ genBatch: 7 }), groupKey({ groupId: "g" })]).toEqual(["batch:7", "g"]);
    expect(inBatch({ groupId: "batch:7" }, { genBatch: 7 })).toBe(true);
    expect(inBatch({ groupId: "batch:8" }, { genBatch: 7 })).toBe(false);
  });
});

describe("nestBatch", () => {
  const ids = (xs: readonly { _id: string }[]) => xs.map((x) => x._id).join(",");
  const of = (...xs: string[]) => xs.map((_id) => ({ _id }));
  const batch = (...xs: string[]) => ({ ids: xs, members: of(...xs) });

  it("unfolds a grouped feed's tile into its batch", () => {
    expect(ids(nestBatch(of("a", "x", "b"), batch("x", "x2", "x3")))).toBe("a,x,x2,x3,b");
  });

  it("gathers members the feed already holds, in the batch's order", () => {
    expect(ids(nestBatch(of("a", "x2", "b", "x"), batch("x", "x2")))).toBe("a,x,x2,b");
  });

  it("gathers a batch's images past its members after them", () => {
    const big = { ids: ["x", "x2", "x3"], members: of("x", "x2") };
    expect(ids(nestBatch(of("a", "x3", "b", "x"), big))).toBe("a,x,x2,x3,b");
  });

  it("keeps the feed's own item for an image it holds", () => {
    const own = { _id: "x", width: 3 };
    const r = nestBatch([own, { _id: "a", width: 1 }], { ids: ["x", "y"], members: [{ _id: "x", width: null }, { _id: "y", width: 2 }] });
    expect(r[0]).toBe(own);
  });

  it("adds nothing to a page's own list", () => {
    expect(ids(nestBatch(of("a", "x", "b", "x3"), batch("x", "x2", "x3"), false))).toBe("a,x,x3,b");
    expect(ids(nestBatch(of("a", "x", "b"), batch("x", "x2"), false))).toBe("a,x,b");
  });

  it("leaves the feed alone for a lone image or a batch outside it", () => {
    expect(ids(nestBatch(of("a", "b"), batch("a")))).toBe("a,b");
    expect(ids(nestBatch(of("a", "b"), { ids: ["a"] }))).toBe("a,b");
    expect(ids(nestBatch(of("a", "b"), batch("x", "y")))).toBe("a,b");
  });

  it("holds still as the walk leaves the batch: nesting the result again changes nothing", () => {
    const once = nestBatch(of("a", "x", "b", "x2", "c"), batch("x", "x2"));
    expect(ids(once)).toBe("a,x,x2,b,c");
    expect(ids(nestBatch(once, batch("x", "x2")))).toBe("a,x,x2,b,c");
  });
});

describe("batchBlock", () => {
  const of = (...xs: string[]) => xs.map((_id) => ({ _id }));

  it("is the run of the batch around the open image", () => {
    expect(batchBlock(of("a", "x", "x2", "x3", "b"), ["x", "x2", "x3"], "x2")).toEqual([1, 3]);
  });

  it("is nothing for an image alone or not in the list", () => {
    expect(batchBlock(of("a", "x", "b"), ["x", "x2"], "x")).toBeNull();
    expect(batchBlock(of("a", "b"), ["x", "x2"], "x")).toBeNull();
  });
});
