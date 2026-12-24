import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import { FeedbackPanel } from "@/features/llm/components/FeedbackPanel";
import { useInsightsTab, type LlmStatus } from "@/features/llm/lib/llmApi";
import { DetailTabs } from "./DetailTabs";

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const ID = "L1:a.png";
const CHECK = { image_id: ID, model: "local", secs: 1, at: 1, summary: "A plain picture.", matched: [], missed: [], unwanted: [], fixes: [], unchecked: [] };
const READY: LlmStatus = { configured: true, ok: true, model: "local", vision: true };
const none = () => Response.json({ detail: "none" }, { status: 404 });

function Viewer({ hasGen }: { hasGen: boolean }) {
  const insights = useInsightsTab();
  return <DetailTabs imageId={ID} hasGen={hasGen} tagCount={3} generation={<p>Recipe</p>} tags={<p>All tags</p>}
    insights={insights ? <FeedbackPanel imageId={ID} /> : undefined} />;
}

/** The viewer's tabs on a server whose kept check is `kept`, and whose new
 * one is `check`. */
function mount({ status = READY, kept = none, check = async () => Response.json(CHECK), failed, hasGen = true }: {
  status?: LlmStatus; kept?: () => Response | Promise<Response>; check?: () => Promise<Response>; failed?: string; hasGen?: boolean;
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["llm", "status"], status);
  let answer = status;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/llm/feedback/")) return init?.method === "POST" ? check() : kept();
    if (url.includes("/llm/pending/")) return Response.json({ pending: false, failed });
    if (url.includes("/llm/status")) return Response.json(answer);
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetch);
  render(<MemoryRouter><QueryClientProvider client={client}><ToastProvider><Viewer hasGen={hasGen} /></ToastProvider></QueryClientProvider></MemoryRouter>);
  const asked = () => fetch.mock.calls.filter(([url, init]) => url.includes("/llm/feedback/") && init?.method === "POST").length;
  return { fetch, asked, recover: () => { answer = READY; } };
}
const tab = () => screen.queryByRole("tab", { name: "AI Insights" });

it("opens on a button, and only the button starts a check", async () => {
  let release!: (r: Response) => void;
  const { asked } = mount({ check: () => new Promise((r) => { release = r; }) });
  expect(screen.queryByRole("tab", { name: "Check" })).toBeNull();
  fireEvent.click(tab()!);
  const button = await screen.findByRole("button", { name: "Check image" });
  expect(asked()).toBe(0);
  fireEvent.click(button);
  expect(await screen.findByLabelText("Checking the image")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check image" })).toBeNull();
  expect(tab()).toBeInTheDocument();
  release(Response.json(CHECK));
  expect(await screen.findByText("A plain picture.")).toBeInTheDocument();
  expect(tab()).toBeInTheDocument();
  expect(asked()).toBe(1);
});

it("offers no check while the kept one is on its way", async () => {
  let release!: (r: Response) => void;
  mount({ kept: () => new Promise((r) => { release = r; }) });
  fireEvent.click(tab()!);
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByRole("button", { name: "Check image" })).toBeNull();
  release(Response.json(CHECK));
  expect(await screen.findByText("A plain picture.")).toBeInTheDocument();
});

it("says a check failed, one run in the background too, and tries again", async () => {
  let ok = false;
  const { asked } = mount({ failed: "The model timed out",
    check: async () => ok ? Response.json(CHECK) : Response.json({ detail: "The server broke" }, { status: 502 }) });
  fireEvent.click(tab()!);
  expect(await screen.findByText("The model timed out")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("The server broke")).toBeInTheDocument();
  ok = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("A plain picture.")).toBeInTheDocument();
  expect(asked()).toBe(2);
});

it.each<[string, LlmStatus]>([
  ["no LLM is set up", { configured: false }],
  ["the model can't see images", { ...READY, vision: false }],
])("isn't there when %s", async (_, status) => {
  const { fetch } = mount({ status, kept: () => Response.json(CHECK) });
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.getByRole("tab", { name: "Generation" })).toBeInTheDocument();
  expect(tab()).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.includes("/llm/feedback/"))).toBe(false);
});

it("keeps the tabs for an image without generation data, opening on Tags and saying why there is no check", () => {
  localStorage.removeItem("imageView:tab");
  const { fetch } = mount({ hasGen: false });
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Generation", "Tags3", "AI Insights"]);
  expect(screen.getByRole("tab", { name: /^Tags/ })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(tab()!);
  expect(screen.getByText(/this file has none/)).toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.includes("/llm/feedback/"))).toBe(false);
  // The tab other images open on is left as it was.
  expect(localStorage.getItem("imageView:tab")).toBeNull();
});

it("keeps a check readable while the model can't be reached, with nothing to start", async () => {
  mount({ status: { configured: true, ok: false, error: "No answer" }, kept: () => Response.json(CHECK) });
  fireEvent.click(tab()!);
  expect(await screen.findByText("A plain picture.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
});

it("says the model isn't answering, and offers the check once it does", async () => {
  const { asked, recover } = mount({ status: { configured: true, ok: false, error: "No answer" } });
  fireEvent.click(tab()!);
  expect(await screen.findByText("The model isn't answering")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Check image" })).toBeNull();
  recover();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Check image" })).toBeInTheDocument());
  expect(asked()).toBe(0);
});
