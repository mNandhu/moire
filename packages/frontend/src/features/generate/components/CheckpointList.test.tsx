import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { PROFILES_KEY } from "@/features/generate/lib/generate";
import { CIVITAI_KEY } from "@/features/civitai/lib/civitai";
import { MODEL_NAMES_KEY } from "@/features/metadata/lib/modelNamesApi";
import { Tooltip } from "@/components/ui/Tooltip";
import { CheckpointList, FixedCheckpoint } from "./CheckpointList";
import type { TagState } from "@/features/llm/lib/advice";

const RATE = { usually: 0.92, sometimes: 0.5, rarely: 0.12, unknown: null };
const row = (key: string, states: TagState[], more: object = {}) => ({
  key, name: key, files: [`SDXL/${key}.safetensors`], current: false, images: 412,
  scores: { count: 87, mean: 4.13, stars: [] }, trials: { helped: 0, hurt: 0, total: 0 },
  tags: states.map((state, i) => ({ tag: ["fog", "rain", "night_sky"][i], state, rate: RATE[state], n: 40, seen: 1, unsure: false })), ...more,
});
const FILES = ["SDXL/hazel_v1.safetensors", "SDXL/hazel_v2.safetensors", "SDXL/walnut.safetensors"];
const LISTING = { tags: ["fog", "rain", "night_sky"], checkpoints: [
  row("hazel_v1", ["usually", "rarely", "unknown"], { trials: { helped: 2, hurt: 1, total: 3 } }),
  row("hazel_v2", ["sometimes", "usually", "usually"], { images: 3, scores: { count: 0, mean: null, stars: [] } }),
] };
const seen = (workflow: string, change: string) => ({ id: "obs_" + change, changes: [change], summary: "", aspect: null, workflow, helped: 2, hurt: 1, total: 3 });

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function mount({ answer = () => Response.json(LISTING), workflow = "wf" as string | undefined, prompt = "fog, rain", touch = false, fresh }: { fresh?: string; answer?: () => Response | Promise<Response>; workflow?: string; prompt?: string; touch?: boolean } = {}) {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => url.includes("/profile")
    ? Response.json({ observations: [seen("wf", "Prompt fog → fog:1.2"), seen("other", "Prompt +rain")] }) : answer());
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: touch && query === "(hover: none)", addEventListener() {}, removeEventListener() {} }));
  const onChange = vi.fn();
  const client = new QueryClient();
  client.setQueryData(PROFILES_KEY, { bases: [], checkpoints: fresh ? [{ name: fresh, base: null, set: false, defaults: {}, new: true }] : [], loras: [] });
  client.setQueryData(CIVITAI_KEY, { enabled: false });
  client.setQueryData(MODEL_NAMES_KEY, { names: [], renamed: [] });
  const at = (p: string) => <MemoryRouter><QueryClientProvider client={client}><CheckpointList value={FILES[0]} options={FILES} onChange={onChange} prompt={p} workflow={workflow} /></QueryClientProvider></MemoryRouter>;
  const { rerender } = render(at(prompt));
  return { fetch, onChange, type: (p: string) => rerender(at(p)), open: () => fireEvent.click(screen.getByRole("button", { name: "Checkpoint" })) };
}
const about = (name: string) => screen.findByRole("group", { name: `About ${name}` });

/** The pointer moving on a row: jsdom's events carry no movement of their own. */
function moveTo(el: Element) {
  const e = new MouseEvent("mousemove", { bubbles: true });
  Object.defineProperty(e, "movementX", { value: 4 });
  fireEvent(el, e);
}

describe("CheckpointList", () => {
  it("lists one just downloaded first, marked new", async () => {
    mount({ fresh: FILES[2] }).open();
    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveTextContent("walnutNew");
    expect(options[0]).toHaveAccessibleName(/^walnut, New/);
    expect(options[1]).not.toHaveTextContent("New");
  });

  it("asks once it opens, never while the prompt is typed", async () => {
    const { fetch, type, open } = mount();
    type("fog, rain, n");
    type("fog, rain, night");
    expect(fetch).not.toHaveBeenCalled();
    open();
    await screen.findByRole("option", { name: /412 images/ });
    const asked = fetch.mock.calls.filter(([url]) => !url.includes("/profile"));
    expect(asked).toHaveLength(1);
    expect(JSON.parse(String(asked[0][1]?.body))).toEqual({ prompt: "fog, rain, night", workflow: "wf" });
  });

  it("says each row in words, with a square a tag", async () => {
    mount().open();
    expect(await screen.findByRole("option", { name: "hazel_v1, in use, draws 1 of 3 tags usually, 1 rarely (rain), 1 too few images to tell, Score 4.1, 412 images" })).toBeInTheDocument();
    const second = screen.getByRole("option", { name: "hazel_v2, draws 2 of 3 tags usually, 1 sometimes, 3 images" });
    expect([...second.querySelectorAll("[data-state]")].map(s => s.getAttribute("data-state"))).toEqual(["sometimes", "usually", "usually"]);
    // Nothing known of it: only its name.
    expect(screen.getByRole("option", { name: "walnut" })).toBeInTheDocument();
  });

  it("follows the arrows with the profile, leaving out what it has nothing on", async () => {
    const { onChange, fetch, open } = mount();
    open();
    const first = await about("hazel_v1");
    expect(within(first).getByText("40 images, too few")).toBeInTheDocument();
    expect(within(first).getByText(/from 87 scored/)).toBeInTheDocument();
    // Tried in this workflow only.
    expect(await within(first).findByText("fog 1.0 → 1.2")).toBeInTheDocument();
    expect(within(first).getByText("2 better · 1 worse")).toBeInTheDocument();
    expect(within(first).queryByText("+rain")).toBeNull();
    const search = screen.getByLabelText("Search options");
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const second = await about("hazel_v2");
    expect(within(second).queryByText(/scored/)).toBeNull();
    expect(within(second).queryByText("Tried here")).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => url.includes("/profile"))).toHaveLength(1);
    // One it knows nothing of has no panel.
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(screen.queryByRole("group", { name: /^About/ })).toBeNull();
    fireEvent.keyDown(search, { key: "ArrowUp" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(FILES[1]);
  });

  it("keeps the panel while the pointer crosses other rows to it", async () => {
    mount().open();
    const panel = await about("hazel_v1");
    vi.useFakeTimers();
    moveTo(screen.getByRole("option", { name: /^hazel_v2/ }));
    act(() => { vi.advanceTimersByTime(60); });
    expect(panel).toBeInTheDocument();
    fireEvent.mouseEnter(panel);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.getByRole("group", { name: "About hazel_v1" })).toBeInTheDocument();
    // Resting on a row, the panel follows.
    moveTo(screen.getByRole("option", { name: /^hazel_v2/ }));
    act(() => { vi.advanceTimersByTime(150); });
    expect(screen.getByRole("group", { name: "About hazel_v2" })).toBeInTheDocument();
  });

  it("isn't moved by a pointer resting where the list opens, nor chosen by a double click's second press", async () => {
    const { onChange, open } = mount();
    open();
    const second = await screen.findByRole("option", { name: /^hazel_v2/ });
    fireEvent.mouseEnter(second);
    fireEvent.mouseMove(second);
    fireEvent.mouseDown(second, { detail: 2 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText("Search options"), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(FILES[0]);
    open();
    fireEvent.mouseDown(await screen.findByRole("option", { name: /^hazel_v2/ }), { detail: 1 });
    expect(onChange).toHaveBeenLastCalledWith(FILES[1]);
  });

  it("without a pointer opens the profile under its row, and a tap on the row still chooses", async () => {
    const { onChange, open } = mount({ touch: true });
    open();
    const more = await screen.findByRole("button", { name: "About hazel_v2" });
    fireEvent.mouseDown(more);
    fireEvent.click(more);
    expect(onChange).not.toHaveBeenCalled();
    expect(more).toHaveAttribute("aria-expanded", "true");
    // The on-screen keyboard stays away until the search is tapped.
    expect(screen.getByLabelText("Search options")).not.toHaveFocus();
    expect(screen.getByText("This prompt")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole("option", { name: /^hazel_v2/ }));
    expect(onChange).toHaveBeenCalledWith(FILES[1]);
  });

  it("is a plain list while loading, on a failure, and after an answer that doesn't read", async () => {
    for (const answer of [() => new Promise<Response>(() => {}), () => new Response("no", { status: 500 }), () => Response.json([])]) {
      const { onChange, fetch, open } = mount({ answer });
      open();
      await waitFor(() => expect(fetch).toHaveBeenCalled());
      expect(screen.getAllByRole("option")).toHaveLength(3);
      expect(screen.queryByRole("group")).toBeNull();
      fireEvent.change(screen.getByLabelText("Search options"), { target: { value: "wal" } });
      fireEvent.keyDown(screen.getByLabelText("Search options"), { key: "Enter" });
      expect(onChange).toHaveBeenCalledWith(FILES[2]);
      cleanup();
    }
  });

  it("asks nothing where no workflow is given", () => {
    const { fetch, open } = mount({ workflow: "" });
    open();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("counts by state once the tags are too many for squares", async () => {
    const tags = Array.from({ length: 40 }, (_, i) => ({ tag: `t${i}`, state: i < 30 ? "usually" : "rarely", rate: 0.9, n: 9, seen: 1, unsure: false }));
    mount({ answer: () => Response.json({ tags: [], checkpoints: [{ ...LISTING.checkpoints[0], tags }] }) }).open();
    const option = await screen.findByRole("option", { name: /draws 30 of 40/ });
    expect(option.querySelectorAll("[data-state]")).toHaveLength(4);
    expect(within(option).getByText("30")).toBeInTheDocument();
  });
});

it("a workflow's own checkpoint: asked once its tip opens, not for each key typed meanwhile", async () => {
  const fetch = vi.fn(async (url: string, _init?: RequestInit) => Response.json(url.includes("/profile") ? { observations: [] } : LISTING));
  vi.stubGlobal("fetch", fetch);
  const client = new QueryClient();
  client.setQueryData(PROFILES_KEY, { bases: [], checkpoints: [], loras: [] });
  const at = (prompt: string) => <MemoryRouter><QueryClientProvider client={client}>
    <Tooltip content={<FixedCheckpoint name={FILES[0]} prompt={prompt} workflow="wf" />}><span>cell</span></Tooltip></QueryClientProvider></MemoryRouter>;
  const { rerender } = render(at("fog"));
  rerender(at("fog, rain"));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.pointerEnter(screen.getByText("cell").parentElement!, { pointerType: "mouse" });
  expect(await screen.findByText("This prompt")).toBeInTheDocument();
  rerender(at("fog, rain, n"));
  rerender(at("fog, rain, night"));
  const asked = fetch.mock.calls.filter(([url]) => !url.includes("/profile"));
  expect(asked.map(([, init]) => JSON.parse(String(init?.body)).prompt)).toEqual(["fog, rain"]);
});
