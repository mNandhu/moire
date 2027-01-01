import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/ui/ConfirmDialog";
import { ToastProvider } from "@/components/ui/Toasts";
import RootRoutes from "@/app/RootRoutes";
import { imageHref } from "@/features/images/lib/imageFilter";
import { imageDetail } from "@/test/images";
import "./ImageView";

// Keys pressed faster than the image view redraws. A real data router (as the
// app's) and the app's own routes, where useNavigate behaves differently,
// and keys sent in one task, so nothing can redraw between them unless the first key made it.

const decoded = vi.hoisted(() => ({ hold: new Set<string>(), waiting: [] as (() => void)[] }));
vi.mock("@/lib/media", async (orig) => ({
  ...(await orig<object>()),
  // Decodes at once, unless the test holds the image.
  loadImage: (id: string) =>
    new Promise<{ src: string }>((ok) => {
      if (decoded.hold.has(id)) decoded.waiting.push(() => ok({ src: "" }));
      else ok({ src: "" });
    }),
}));

const id = (n: number) => `L1:${n}.png`;
let rows: ReturnType<typeof imageDetail>[];
let writes: string[];

beforeEach(() => {
  decoded.hold.clear();
  decoded.waiting = [];
  writes = [];
  rows = [0, 1, 2, 3, 4, 5].map((n) => imageDetail({ _id: id(n), score: 0, quarantined: false }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
  Element.prototype.scrollIntoView = vi.fn();
  // The router makes a Request per navigation; Node's refuses jsdom's signal.
  const NodeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(input, { ...init, signal: undefined });
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      const { pathname, searchParams } = new URL(input, "http://x");
      const path = decodeURIComponent(pathname);
      const one = path.match(/^\/api\/v1\/images\/(L1:\d\.png)(?:\/(\w+))?$/);
      if (one && init?.method === "POST") {
        const row = rows.find((r) => r._id === one[1])!;
        if (one[2] === "viewed") return new Response(null, { status: 204 });
        const { expected, ...body } = JSON.parse(String(init.body));
        writes.push(`${one[2]} ${one[1]} ${JSON.stringify(body)}`);
        const [field] = Object.keys(body) as ("score" | "quarantined")[];
        const previous = row[field];
        if (expected !== undefined && expected !== previous) return new Response("{}", { status: 409 });
        Object.assign(row, body);
        return json({ _id: row._id, ...body, previous });
      }
      if (one) return json(rows.find((r) => r._id === one[1]));
      const batch = searchParams.get("group_id");
      if (path === "/api/v1/images") return json(batch ? rows.filter((r) => `batch:${r.gen_batch}` === batch) : rows);
      if (path === "/api/v1/onboarding") return json({ status: "done" });
      // No ComfyUI.
      if (path.startsWith("/api/v1/generate/hires/")) return new Response("{}", { status: 400 });
      return json([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)));
/** All the keys in one task. */
const keys = (...names: string[]) =>
  act(async () => {
    for (const key of names) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

async function open(entry: string) {
  const router = createMemoryRouter([{ path: "*", element: <RootRoutes /> }], { initialEntries: [entry] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  const at = () => decodeURIComponent(router.state.location.pathname).replace("/image/", "");
  return { ...view, at, query: () => new URLSearchParams(router.state.location.search) };
}
async function openView(n: number) {
  const v = await open(imageHref(id(n)));
  await waitFor(() => expect(v.container.querySelector('button[aria-label="Next"]')).toBeEnabled());
  await settle();
  return v;
}

describe("a key right after a step", () => {
  it("scores the image stepped to", async () => {
    const { at } = await openView(1);
    await keys("ArrowRight", "3");
    await settle();
    expect(at()).toBe(id(2));
    expect(writes).toEqual([`score ${id(2)} {"score":3}`]);
  });

  it("quarantines the image stepped to", async () => {
    await openView(1);
    await keys("ArrowRight", "x");
    await settle();
    expect(writes).toEqual([`quarantine ${id(2)} {"quarantined":true}`]);
  });

  it("goes to the image stepped to while the view still holds the one before", async () => {
    decoded.hold = new Set([id(2), id(3)]);
    const { at } = await openView(1);
    rows[2].score = 4;
    await keys("ArrowRight");
    await settle();
    await keys("3");
    await keys("ArrowRight", "x");
    await settle();
    expect(at()).toBe(id(3));
    expect(writes).toEqual([`score ${id(2)} {"score":3}`, `quarantine ${id(3)} {"quarantined":true}`]);
  });

  it("steps again from there, each arrow counting", async () => {
    const { at } = await openView(1);
    await keys("ArrowRight", "ArrowRight", "5", "ArrowLeft", "2");
    await settle();
    expect(at()).toBe(id(2));
    expect(writes.sort()).toEqual([`score ${id(2)} {"score":2}`, `score ${id(3)} {"score":5}`]);
  });
});

it("Down right after a step goes into the batch of the image stepped to", async () => {
  rows[2].gen_batch = rows[3].gen_batch = 7;
  const { at, query } = await openView(1);
  await keys("ArrowRight", "ArrowDown");
  await waitFor(() => expect(query().get("group_id")).toBe("batch:7"));
  expect(at()).toBe(id(2));
  await settle();
  await keys("ArrowRight", "3");
  await settle();
  expect(at()).toBe(id(3));
  expect(writes).toEqual([`score ${id(3)} {"score":3}`]);
});

it("a key right after opening an image goes to the view, not the gallery under it", async () => {
  const { container, at } = await open("/");
  await waitFor(() => expect(container.querySelector(`[data-tile-id="${id(0)}"]`)).not.toBeNull());
  // The view's code is fetched after boot; here, by a first open.
  await keys("ArrowRight");
  await keys("Enter");
  await waitFor(() => expect(container.querySelector('button[aria-label="Collapse panel"]')).not.toBeNull());
  await keys("Escape");
  await waitFor(() => expect(at()).toBe("/"));
  await settle();
  await keys("Enter", "ArrowRight", "4");
  await settle();
  expect(at()).toBe(id(1));
  expect(writes).toEqual([`score ${id(1)} {"score":4}`]);
});

it("Ctrl+Z in the view takes back what was done there or in the gallery", async () => {
  await openView(1);
  await keys("4", "ArrowRight", "x");
  await settle();
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
  });
  await settle();
  expect(rows.slice(1, 3).map((r) => [r.score, r.quarantined])).toEqual([[0, false], [0, false]]);
  expect(writes).toHaveLength(4);
});

it("X pressed twice at once is back where it was", async () => {
  await openView(1);
  await keys("x", "x");
  await settle();
  expect(writes).toEqual([`quarantine ${id(1)} {"quarantined":true}`, `quarantine ${id(1)} {"quarantined":false}`]);
});

it("nothing pressed after Escape reaches the image being left, nor goes back twice", async () => {
  const { container, at } = await open("/");
  await waitFor(() => expect(container.querySelector(`[data-tile-id="${id(0)}"]`)).not.toBeNull());
  await keys("ArrowRight");
  await keys("Enter");
  await waitFor(() => expect(container.querySelector('button[aria-label="Collapse panel"]')).not.toBeNull());
  await keys("Escape", "x", "Escape");
  await settle();
  expect(at()).toBe("/");
  expect(writes).toEqual([]);
});
