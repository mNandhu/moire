import { RUN_VIEWS_KEY } from "@/features/generate/lib/generateKeys";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThumbnailTile } from "@/features/images/components/ThumbnailTile";
import { DEFAULT_FILTERS, serializeFiltersForPeek, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { ToastProvider } from "@/components/ui/Toasts";
import { feedItem } from "@/test/images";
import { IMAGE_GROUPS_PREFIX } from "@/features/images/lib/imageApi";
import { useImageFeed, useImageGroups } from "./useImageFeed";
import { useTriage } from "./useTriage";
import { useTriageUndo } from "./useTriageUndo";
import { useHotkeys } from "@/hooks/useHotkeys";
import { invalidateFeeds } from "@/features/images/lib/feedCache";
import { useQueryClient } from "@tanstack/react-query";

const FLAT: Filters = { ...DEFAULT_FILTERS };
const GROUPED: Filters = { ...DEFAULT_FILTERS, group: true };

/** A server of one batch of three (a, b, c) and a lone image (z). */
let rows: FeedItem[];
let failWrites: boolean;
let writes: string[];
/** Holds every write until it resolves. */
let writeGate: Promise<void> | null;
const G = (d: FeedItem) => (d._id === "z" ? null : "g1");

beforeEach(() => {
  rows = ["a", "b", "c", "z"].map((id) => feedItem({ _id: id, path: `out/${id}.png` }));
  failWrites = false;
  writes = [];
  writeGate = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (init?.method === "POST") {
        const [, id, what] = url.pathname.match(/images\/([^/]+)\/(\w+)$/)!;
        const { expected, ...body } = JSON.parse(init.body as string);
        writes.push(`${what} ${id} ${JSON.stringify(body)}`);
        if (writeGate) await writeGate;
        if (failWrites) return new Response(JSON.stringify({ detail: "down" }), { status: 500 });
        const [field] = Object.keys(body) as ("score" | "quarantined")[];
        const previous = rows.find((r) => r._id === id)![field] ?? (field === "score" ? 0 : false);
        if (expected !== undefined && expected !== previous) {
          return new Response(JSON.stringify({ detail: "changed" }), { status: 409 });
        }
        rows = rows.map((r) => (r._id === id ? { ...r, ...body } : r));
        return json({ previous });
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

/** The peek's thumbnails load (jsdom loads none). */
const loadPeek = () => document.querySelectorAll("img[aria-hidden]").forEach((img) => fireEvent.load(img));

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
  const qc = useQueryClient();
  const undo = useTriageUndo(() => invalidateFeeds(qc));
  useHotkeys([{ ...undo }], { fields: true });
  return (
    <div ref={root}>
      <input aria-label="search" />
      <input type="checkbox" aria-label="box" />
      <div role="dialog">
        <button>in a dialog</button>
      </div>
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
        <MemoryRouter>
          <Grid filters={filters} />
        </MemoryRouter>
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
    await waitFor(() => {
      loadPeek();
      expect(shown()[0]).toBe("b");
    }, { timeout: 4000 });
    await press("5");
    expect(writes).toEqual(['score b {"score":5}']);
    expect(shown()[0]).toBe("b");
    expect(tiles()[0].querySelector('[aria-label="Score 5 of 5"]')).not.toBeNull();
    await press("x");
    expect(writes[writes.length - 1]).toBe('quarantine b {"quarantined":true}');
    // The batch keeps its own image, one fewer.
    expect(tiles()[0].getAttribute("data-tile-id")).toBe("a");
    // Until the next is on screen there is nothing to press X on: not c,
    // unseen yet, nor the tile's own image.
    await press("x");
    expect(writes).toHaveLength(2);
    await waitFor(() => {
      loadPeek();
      expect(shown()[0]).toBe("c");
    });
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

  it("marks an ended run for refresh after quarantine", async () => {
    const { point, qc } = await show(FLAT);
    const key = [...RUN_VIEWS_KEY, "run-00001"];
    qc.setQueryData(key, { state: "ended" });
    point(0);
    await press("x");
    expect(writes).toEqual(['quarantine a {"quarantined":true}']);
    expect(qc.getQueryState(key)?.isInvalidated).toBe(true);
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

const ctrlZ = (init: KeyboardEventInit = {}) => press("z", { ctrlKey: true, ...init });
const row = (id: string) => rows.find((r) => r._id === id)!;

describe("Ctrl+Z", () => {
  it("takes back scores and quarantines one by one, newest first, each to what was there", async () => {
    rows[1] = { ...rows[1], score: 2 };
    const { point, shown, tiles } = await show(FLAT);
    point(1);
    await press("4");
    await press("4"); // its own score: cleared
    await press("x");
    expect(shown()).toEqual(["a", "c", "z"]);
    point(0);
    await press("5");

    await ctrlZ();
    expect(row("a").score).toBe(0);
    expect(screen.getByText("Undone: a back to no score")).toBeInTheDocument();
    await ctrlZ();
    // Back in its place, not at an end.
    await waitFor(() => expect(shown()).toEqual(["a", "b", "c", "z"]));
    expect(screen.getByText("Undone: b out of quarantine")).toBeInTheDocument();
    await ctrlZ();
    expect(row("b").score).toBe(4);
    await ctrlZ();
    expect(row("b")).toMatchObject({ score: 2, quarantined: false });
    expect(screen.getByText("Undone: b back to score 2")).toBeInTheDocument();
    expect(tiles()[1].querySelector('[aria-label="Score 2 of 5"]')).not.toBeNull();
    // Nothing left.
    const sent = writes.length;
    await ctrlZ();
    expect(writes).toHaveLength(sent);
  });

  it("goes back to the server's score, not the one an old tile showed", async () => {
    const { point } = await show(FLAT);
    rows[0] = { ...rows[0], score: 3 };
    point(0);
    await press("5");
    await ctrlZ();
    expect(row("a").score).toBe(3);
  });

  it("leaves a value changed since by other means, and says so", async () => {
    const { point, tiles } = await show(FLAT);
    point(0);
    await press("5");
    rows[0] = { ...rows[0], score: 1 };
    await ctrlZ();
    expect(row("a").score).toBe(1);
    expect(screen.getByText("Not undone: a changed since")).toBeInTheDocument();
    await waitFor(() => expect(tiles()[0].querySelector('[aria-label="Score 1 of 5"]')).not.toBeNull());
  });

  it("pressed before the write lands waits for it, each press its own step", async () => {
    const { point } = await show(FLAT);
    let open = () => {};
    writeGate = new Promise((ok) => (open = ok));
    point(0);
    await press("2");
    point(1);
    await press("3");
    await ctrlZ();
    await ctrlZ();
    writeGate = null;
    open();
    await waitFor(() => expect(writes).toHaveLength(4));
    await waitFor(() => expect([row("a").score, row("b").score]).toEqual([0, 0]));
  });

  it("passes over a change that failed, and keeps a step it could not write", async () => {
    const { point } = await show(FLAT);
    point(0);
    await press("2");
    failWrites = true;
    point(1);
    await press("3");
    await ctrlZ(); // a's, and it fails
    expect(row("a").score).toBe(2);
    failWrites = false;
    await ctrlZ();
    expect(row("a").score).toBe(0);
    expect(row("b").score ?? 0).toBe(0);
  });

  it("puts a batch's image back on its tile, and one restored back in quarantine", async () => {
    const { point, shown } = await show(GROUPED);
    point(0);
    await press("x");
    expect(shown()).toEqual(["b", "z"]);
    await ctrlZ();
    await waitFor(() => expect(shown()).toEqual(["a", "z"]));
    expect(batchMark(3)).not.toBeNull();
  });

  it("in the quarantined view sends a restored image back", async () => {
    rows = rows.map((r) => ({ ...r, quarantined: true }));
    const { point, shown } = await show({ ...FLAT, quarantined: true });
    point(2);
    await press("x");
    await ctrlZ();
    await waitFor(() => expect(shown()).toEqual(["a", "b", "c", "z"]));
    expect(screen.getByText("Undone: c back in quarantine")).toBeInTheDocument();
  });

  it("is a text field's own, a dialog's, and once per press", async () => {
    const { point } = await show(FLAT);
    point(0);
    await press("2");
    await press("3");
    const from = async (el: Element, init: KeyboardEventInit = {}) => {
      let free = true;
      await act(async () => {
        free = fireEvent.keyDown(el, { key: "z", ctrlKey: true, ...init });
        await new Promise((r) => setTimeout(r, 20));
      });
      return free;
    };
    expect(await from(screen.getByLabelText("search"))).toBe(true);
    expect(await from(screen.getByText("in a dialog"))).toBe(true);
    expect(await from(document.body, { shiftKey: true })).toBe(true);
    await from(document.body, { repeat: true });
    expect(row("a").score).toBe(3);
    expect(await from(screen.getByLabelText("box"))).toBe(false);
    expect(row("a").score).toBe(2);
  });
});

it("X pressed while an undo's read of the feed is under way still takes the image out", async () => {
  const { qc, point, shown } = await show(FLAT);
  point(0);
  await press("x");
  expect(shown()).toEqual(["b", "c", "z"]);
  await act(async () => {
    const stale = rows.filter((r) => !r.quarantined);
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify(stale), { status: 200 });
    });
    void qc.refetchQueries({ queryKey: ["images"] });
  });
  await press("x");
  await act(() => new Promise((r) => setTimeout(r, 80)));
  expect(shown()).toEqual(["c", "z"]);
});
