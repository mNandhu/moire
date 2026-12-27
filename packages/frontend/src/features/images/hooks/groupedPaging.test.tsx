import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FILTERS, serializeFiltersForPeek, type FeedItem, type Filters } from "@/features/images/lib/imageFilter";
import { invalidateFeeds, takeImageOut } from "@/features/images/lib/feedCache";
import { recordTriage } from "@/features/images/lib/triageHistory";
import { putTriage } from "@/features/images/lib/triageImage";
import { undoTriage } from "@/features/images/lib/triageUndo";
import { feedItem } from "@/test/images";
import { useImageGroups } from "./useImageFeed";

const GROUPED: Filters = { ...DEFAULT_FILTERS, group: true };
const PAGE = 2;

/** The library, newest first: an image is `<batch><n>`, its batch's images
 * lying further and further down. */
const LIBRARY = ["a1", "b1", "c1", "a2", "d1", "b2", "e1", "a3", "f1"];
const batchOf = (id: string) => id[0];
let gone: Set<string>;
let reads: number;

beforeEach(() => {
  gone = new Set();
  reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://x");
      if (init?.method === "POST") {
        const id = url.pathname.split("/").slice(-2)[0];
        const previous = gone.has(id);
        if (JSON.parse(init.body as string).quarantined) gone.add(id);
        else gone.delete(id);
        return new Response(JSON.stringify({ previous }), { status: 200 });
      }
      reads++;
      // A page after the cursor's place in the library, as the server pages.
      const shown = LIBRARY.filter((id) => !gone.has(id));
      const heads = shown.filter((id, i) => shown.findIndex((x) => batchOf(x) === batchOf(id)) === i);
      const after = LIBRARY.indexOf(url.searchParams.get("cursor") ?? "");
      const page = heads.filter((id) => LIBRARY.indexOf(id) > after).slice(0, PAGE);
      return new Response(
        JSON.stringify(
          page.map((id) => ({ ...tile(id), group_count: shown.filter((x) => batchOf(x) === batchOf(id)).length })),
        ),
        { status: 200, headers: page.length < PAGE ? {} : { "X-Next-Cursor": page[page.length - 1] } },
      );
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const tile = (id: string): FeedItem => ({ ...feedItem({ _id: id, path: `${id}.png` }), group_id: batchOf(id) });

let qc: QueryClient;
beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
});

/** A visit to the grouped gallery. */
async function visit() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const h = renderHook(() => useImageGroups(GROUPED, true, PAGE), { wrapper });
  await waitFor(() => expect(h.result.current.isPending).toBe(false));
  return {
    ids: () => h.result.current.items.map((x) => x._id),
    settled: () => waitFor(() => expect(h.result.current.isFetching).toBe(false)),
    more: async () => {
      await act(async () => void (await h.result.current.fetchNextPage()));
    },
    toTheEnd: async () => {
      while (h.result.current.hasNextPage) await act(async () => void (await h.result.current.fetchNextPage()));
    },
    leave: h.unmount,
  };
}

/** X on a batch's tile while it shows `id`, as useTriage does it. */
const quarantine = (id: string) =>
  act(async () => {
    const next = LIBRARY.find((x) => batchOf(x) === batchOf(id) && x !== id && !gone.has(x));
    takeImageOut(qc, id, { peek: serializeFiltersForPeek(GROUPED), groupId: batchOf(id), next: next ? tile(next) : undefined });
    await recordTriage(qc, "quarantine", async () => [await putTriage(qc, "quarantine", id, 1)]);
  });

describe("quarantining a batch's cover", () => {
  it("keeps its tile's place, and paging on shows each batch once", async () => {
    const v = await visit();
    expect(v.ids()).toEqual(["a1", "b1"]);
    await quarantine("a1");
    await quarantine("b1");
    await waitFor(() => expect(v.ids()).toEqual(["a2", "b2"]));
    const before = reads;
    await v.more();
    await quarantine("a2");
    await waitFor(() => expect(v.ids().slice(0, 2)).toEqual(["a3", "b2"]));
    await v.toTheEnd();
    await waitFor(() => expect(v.ids()).toEqual(["a3", "b2", "c1", "d1", "e1", "f1"]));
    // The pages after, and no other: nothing was read over to say so.
    expect(reads - before).toBe(4);
    // The last of a batch goes from every page it was read onto.
    await quarantine("a3");
    await waitFor(() => expect(v.ids()).toEqual(["b2", "c1", "d1", "e1", "f1"]));
  });

  it("is in the server's order on a later visit, also once paged on", async () => {
    const v = await visit();
    await quarantine("a1");
    await v.more();
    v.leave();
    const again = await visit();
    await again.settled();
    await again.toTheEnd();
    expect(again.ids()).toEqual(["b1", "c1", "a2", "d1", "e1", "f1"]);
  });

  it("holds still for a second reader of the list (the image view over it)", async () => {
    const v = await visit();
    await quarantine("a1");
    const before = reads;
    const over = await visit();
    await over.settled();
    over.leave();
    expect(reads).toBe(before);
    expect(v.ids()).toEqual(["a2", "b1"]);
  });

  it("taken back, is on its cover in its place again, each batch once", async () => {
    const v = await visit();
    await quarantine("a1");
    await v.toTheEnd();
    await act(async () => {
      await undoTriage(qc);
      invalidateFeeds(qc);
    });
    await v.settled();
    expect(v.ids()).toEqual(["a1", "b1", "c1", "d1", "e1", "f1"]);
  });
});
