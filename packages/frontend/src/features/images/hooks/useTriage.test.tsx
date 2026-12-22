import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThumbnailTile } from "@/features/images/components/ThumbnailTile";
import { DEFAULT_FILTERS, serializeFiltersForPeek, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { ToastProvider } from "@/components/ui/Toasts";
import { feedItem } from "@/test/images";
import { IMAGE_GROUPS_PREFIX } from "@/features/images/lib/imageApi";
import { useImageFeed, useImageGroups } from "./useImageFeed";
import { useTriage } from "./useTriage";

const FLAT: Filters = { ...DEFAULT_FILTERS };
const GROUPED: Filters = { ...DEFAULT_FILTERS, group: true };

/** A server of one batch of three (a, b, c) and a lone image (z). */
let rows: FeedItem[];
let failWrites: boolean;
let writes: string[];
const G = (d: FeedItem) => (d._id === "z" ? null : "g1");

beforeEach(() => {
  rows = ["a", "b", "c", "z"].map((id) => feedItem({ _id: id, path: `out/${id}.png` }));
  failWrites = false;
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (init?.method === "POST") {
        const [, id, what] = url.pathname.match(/images\/([^/]+)\/(\w+)$/)!;
        writes.push(`${what} ${id} ${init.body as string}`);
        if (failWrites) return new Response(JSON.stringify({ detail: "down" }), { status: 500 });
        rows = rows.map((r) => (r._id === id ? { ...r, ...JSON.parse(init.body as string) } : r));
        return json({});
      }
      const quarantined = url.searchParams.get("quarantined") === "1";
      const shown = rows.filter((r) => !!r.quarantined === quarantined);
      const one = url.pathname.match(/images\/([a-z])$/)?.[1];
      if (one) return json(rows.find((r) => r._id === one));
      if (url.pathname.endsWith("/groups")) {
        const heads = shown.filter((r, i) => !G(r) || shown.findIndex((x) => G(x) === G(r)) === i);
        return json(heads.map((r) => ({ ...r, group_id: G(r), group_count: G(r) ? shown.filter(G).length : 1 })));
      }
      return json(url.searchParams.get("group_id") ? shown.filter(G) : shown);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const opened = vi.fn();

/** The gallery's grid, down to its tiles and its keys. */
function Grid({ filters }: { filters: Filters }) {
  const feed = useImageFeed(filters, undefined, !filters.group);
  const groups = useImageGroups(filters, filters.group);
  const items = (filters.group ? groups : feed).items;
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  useTriage({
    items,
    focusedIndex,
    setFocusedIndex,
    enabled: true,
    quarantined: filters.quarantined,
    gridColsRef: { current: 2 },
    getScrollContainer: () => root.current,
    openTile: opened,
    peekQuery: serializeFiltersForPeek(filters),
  });
  return (
    <div ref={root}>
      {items.map((item, i) => (
        <ThumbnailTile
          key={item.group_id ?? item._id}
          item={item}
          index={i}
          selected={false}
          selectionMode={false}
          onToggle={() => {}}
          onOpen={opened}
          focused={i === focusedIndex}
          peekQuery={serializeFiltersForPeek(filters)}
        />
      ))}
    </div>
  );
}

async function show(filters: Filters) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <Grid filters={filters} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.container.querySelector("[data-tile-id]")).not.toBeNull());
  const tiles = () => [...view.container.querySelectorAll("[data-tile-id]")];
  return {
    qc,
    tiles,
    shown: () => tiles().map((t) => t.getAttribute("data-shown-id")),
    /** Point the mouse at a tile and leave it there. */
    point: (i: number) => {
      document.elementFromPoint = () => tiles()[i] ?? null;
      fireEvent.pointerMove(window, { clientX: 5 + i, clientY: 5, pointerType: "mouse" });
      fireEvent.mouseEnter(tiles()[i]);
    },
  };
}
const press = async (key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    fireEvent.keyDown(window, { key, ...init });
    await new Promise((r) => setTimeout(r, 20));
  });
};
const batchMark = (n: number) => screen.queryByLabelText(`${n} variations in this batch`);

describe("triage keys on a batch's tile", () => {
  it("score the image on it, not the batch, and the same score again clears it", async () => {
    const { point, tiles } = await show(GROUPED);
    point(0);
    await press("4");
    expect(writes).toEqual(['score a {"score":4}']);
    expect(tiles()[0].querySelector('[aria-label="Score 4 of 5"]')).not.toBeNull();
    await press("4");
    expect(writes[writes.length - 1]).toBe('score a {"score":0}');
    expect(tiles()[0].querySelector('[aria-label^="Score"]')).toBeNull();
  });

  it("act on the member the pointer has cycled to", async () => {
    const { point, tiles, shown } = await show(GROUPED);
    point(0);
    // Hover intent, then a frame: past the tile's own image, on to b.
    await waitFor(() => expect(shown()[0]).toBe("b"), { timeout: 4000 });
    await press("5");
    expect(writes).toEqual(['score b {"score":5}']);
    expect(shown()[0]).toBe("b");
    expect(tiles()[0].querySelector('[aria-label="Score 5 of 5"]')).not.toBeNull();
    await press("x");
    expect(writes[writes.length - 1]).toBe('quarantine b {"quarantined":true}');
    // The batch keeps its own image, one fewer, and the next is on screen.
    expect(tiles()[0].getAttribute("data-tile-id")).toBe("a");
    expect(shown()[0]).toBe("c");
    expect(tiles()[0].querySelector('[aria-label="2 variations in this batch"]')).not.toBeNull();
  }, 10_000);

  it("X takes one image at a time, the tile going with the last", async () => {
    const { point, shown, qc } = await show(GROUPED);
    point(0);
    expect(batchMark(3)).not.toBeNull();
    await press("x");
    expect(shown()).toEqual(["b", "z"]);
    expect(batchMark(2)).not.toBeNull();
    await press("x");
    expect(shown()).toEqual(["c", "z"]);
    await press("x");
    expect(shown()).toEqual(["z"]);
    expect(writes.map((w) => w.split(" ")[1])).toEqual(["a", "b", "c"]);
    // No refetch told it so: the patched view is what the server has.
    await act(() => qc.refetchQueries({ queryKey: ["image-groups"] }));
    expect(shown()).toEqual(["z"]);
  });

  it("the flat feed cached beside it loses the image too", async () => {
    const { point, qc } = await show(GROUPED);
    qc.setQueryData(["images", 60, { ...FLAT }], { pages: [{ items: rows, next: null }], pageParams: [null] });
    point(0);
    await press("x");
    const flat = qc.getQueryData(["images", 60, { ...FLAT }]) as { pages: { items: FeedItem[] }[] };
    expect(flat.pages[0].items.map((d) => d._id)).toEqual(["b", "c", "z"]);
  });

  it("a failed X puts the image and the count back", async () => {
    const { point, shown } = await show(GROUPED);
    failWrites = true;
    point(0);
    await press("x");
    await waitFor(() => expect(shown()).toEqual(["a", "z"]));
    expect(batchMark(3)).not.toBeNull();
  });

  it("X restores in the quarantined view", async () => {
    rows = rows.map((r) => ({ ...r, quarantined: true }));
    const { point, shown } = await show({ ...GROUPED, quarantined: true });
    point(0);
    await press("x");
    expect(writes).toEqual(['quarantine a {"quarantined":false}']);
    expect(shown()).toEqual(["b", "z"]);
  });

  it("arrows focus tiles and Enter opens the focused one", async () => {
    const { tiles } = await show(GROUPED);
    await press("ArrowRight");
    await press("ArrowRight");
    expect(tiles()[1].className).toContain("ring-brand-400");
    await press("Enter");
    expect(opened).toHaveBeenLastCalledWith("z");
  });
});

describe("held keys", () => {
  it.each([FLAT, GROUPED])("write once", async (filters) => {
    const { point, shown } = await show(filters);
    point(0);
    await press("3");
    await press("3", { repeat: true });
    await press("3", { repeat: true });
    expect(writes).toEqual(['score a {"score":3}']);
    await press("x");
    const after = shown();
    await press("x", { repeat: true });
    expect(writes).toHaveLength(2);
    expect(shown()).toEqual(after);
  });
});

it("in the flat feed X takes the tile at once and a failure brings it back", async () => {
  const { point, shown } = await show(FLAT);
  point(1);
  await press("x");
  expect(shown()).toEqual(["a", "c", "z"]);
  failWrites = true;
  await press("x");
  await waitFor(() => expect(shown()).toEqual(["a", "c", "z"]));
  expect(writes.map((w) => w.split(" ")[1])).toEqual(["b", "c"]);
});

it("X in the flat feed has a grouped view cached for the same filters read again", async () => {
  const { qc, point } = await show(FLAT);
  const key = [...IMAGE_GROUPS_PREFIX, 100, GROUPED];
  const page = [feedItem({ _id: "a", path: "out/a.png", group_id: "g1", group_count: 3 })];
  // Its batch's tile showing the image, then another of the batch.
  for (const tile of [0, 0]) {
    qc.setQueryData(key, { pages: [{ items: page, next: null }], pageParams: [null] });
    expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
    point(tile);
    await press("x");
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
  }
  expect(writes.map((w) => w.split(" ")[1])).toEqual(["a", "b"]);
});
