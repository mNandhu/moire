import { describe, expect, it } from "vitest";
import { pickPreviewGroup, previewTiles, PREVIEW_BATCH } from "./batchPreview";
import type { FeedItem } from "./imageFilter";

const row = (id: string, group?: string, count?: number, extra: Partial<FeedItem> = {}) =>
  ({ _id: id, thumb_url: `/t/${id}?v=1`, group_id: group ?? null, group_count: count, ...extra }) as FeedItem;

describe("pickPreviewGroup", () => {
  it("takes the first batch of four or more", () => {
    expect(pickPreviewGroup([row("a", "g1", 2), row("b", "g2", 5), row("c", "g3", 9)])).toBe("g2");
  });
  it("else the largest", () => {
    expect(pickPreviewGroup([row("a", "g1", 2), row("b", "g2", 3), row("c")])).toBe("g2");
  });
  it("none without a batch of two, or only quarantined ones", () => {
    expect(pickPreviewGroup([row("a", "g1", 1), row("b")])).toBeNull();
    expect(pickPreviewGroup([row("a", "g1", 4, { quarantined: true })])).toBeNull();
    expect(pickPreviewGroup([])).toBeNull();
  });
});

describe("previewTiles", () => {
  it("draws every tile for an empty library", () => {
    const { batch, feed } = previewTiles([], null, [], 5);
    expect(batch).toHaveLength(PREVIEW_BATCH);
    expect([...batch, ...feed].every((t) => !t.src)).toBe(true);
    expect(feed).toHaveLength(5);
  });

  it("shows the batch's members and the other rows as the feed", () => {
    const rows = [row("x"), row("m1", "g", 3), row("y")];
    const { batch, feed } = previewTiles(rows, "g", [row("m1", "g"), row("m2", "g"), row("m3", "g")], 3);
    expect(batch.map((t) => t.src)).toEqual(["/t/m1?v=1&size=small", "/t/m2?v=1&size=small", "/t/m3?v=1&size=small"]);
    expect(feed.map((t) => !!t.src)).toEqual([true, true, false]);
    expect(feed.some((t) => t.src?.includes("m1"))).toBe(false);
  });

  it("with no batch, opens the newest image among drawn batch-mates", () => {
    const { batch, feed } = previewTiles([row("a"), row("b")], null, [], 2);
    expect(batch.map((t) => !!t.src)).toEqual([false, true, false, false]);
    expect(batch[1].src).toContain("/t/a");
    expect(feed.map((t) => t.src?.includes("/t/b") ?? false)).toEqual([true, false]);
  });

  it("never repeats an image to fill the feed", () => {
    const { feed } = previewTiles([row("a")], null, [], 4);
    expect(feed.every((t) => !t.src)).toBe(true);
  });
});
