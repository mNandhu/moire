import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider, useToast } from "@/components/ui/Toasts";
import type { Judgment, Observation } from "../lib/compare";
import type { Trial } from "../lib/trials";
import { CompareCardView } from "./ConversationCompare";

const snap = { source: "batch" as const, seed: 7, index: 0, missing: [] };
const trial = (diff: Trial["diff"]): Trial => ({ batch: 2, baseline_image: "base", baseline: snap, trial: snap, stored: true, diff });
const smile = { field: "prompt", before: "smile", after: null };
const observation: Observation = {
  checkpoint: null, aspect: null, level: "change", changes: [], conflicting: [], other: [],
  supporting: [{ trial: "t1", effect: "better", outputs: 1, reasons: [] }],
  helped: 1, hurt: 0, total: 1, lead: false, confidence: "normal", summary: "it helped",
};
const retry = vi.fn();

let phone = false;
beforeEach(() => {
  phone = false;
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query.includes("767px"), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { headers: { "content-type": "image/png" } })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); retry.mockClear(); });

function Card({ start = {}, diff = [smile], unsent = false }: { start?: Judgment; diff?: Trial["diff"]; unsent?: boolean }) {
  const [judgment, judge] = useState<Judgment>(start);
  const { push } = useToast();
  return <>
    <button onClick={() => { push("2 images", { title: "Generation complete" }); push("It broke", { title: "Scan failed", type: "error" }); }}>Notify</button>
    <output>{JSON.stringify(judgment)}</output>
    <CompareCardView card={{ id: "cardaaaa", first: "base", second: "out", branch: 1 }} state={{ judgment, unsent }} ratio={1}
      label={id => id === "base" ? "#1" : "#2"} thumb={id => "/thumb/" + id} trial={trial(diff)} seeds={{ baseline: 7, output: 7 }}
      judge={judge} retry={retry} close={() => {}} observations={[observation]} trialId="t1" />
  </>;
}
const mount = (props: Parameters<typeof Card>[0] = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ToastProvider><Card {...props} /></ToastProvider>
  </QueryClientProvider>);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const view = () => screen.getByRole("dialog", { name: "Compare #1 and #2" });
const inView = (name: string | RegExp) => within(view()).getByRole("button", { name });
const pressed = (name: string) => inView(name).getAttribute("aria-pressed") === "true";
const said = () => JSON.parse(document.querySelector("output")!.textContent!);

it("names what the effect rates: the one change, or how many", () => {
  mount();
  expect(screen.getByRole("group", { name: "Effect of \u2212smile" })).toHaveTextContent("\u2212smile");
  cleanup();
  mount({ diff: [smile, { field: "cfg", before: "5", after: "7" }] });
  expect(screen.getByRole("group", { name: "Effect of the 2 changes" })).toHaveTextContent("2 changes");
  expect(screen.getByText("CFG 5 → 7")).toBeInTheDocument();
});

it("clears a choice picked again", () => {
  mount();
  fireEvent.click(button("Better"));
  expect(said()).toEqual({ effect: "better" });
  expect(button("helped 1 of 1")).toHaveTextContent("1/1");
  fireEvent.click(button("Better"));
  expect(said()).toEqual({});
});

it("says Retry on a judgment that wasn't saved", () => {
  mount({ start: { preference: "first" }, unsent: true });
  fireEvent.click(button("Retry"));
  expect(retry).toHaveBeenCalledOnce();
});

it("flips on a tap at any zoom, never on a pan", () => {
  mount();
  fireEvent.click(button("Open #1 larger"));
  fireEvent.click(inView("Flip (Space)"));
  const zoom = within(view()).getByRole("slider", { name: "Zoom" });
  fireEvent.change(zoom, { target: { value: "2" } });
  expect(zoom).toHaveAttribute("aria-valuetext", "2×");
  const img = view().querySelector("img")!;
  fireEvent.pointerDown(img, { isPrimary: true, clientX: 100, clientY: 100 });
  fireEvent.click(img, { clientX: 140, clientY: 100 });
  expect(pressed("Show #1")).toBe(true);
  fireEvent.pointerDown(img, { isPrimary: true, clientX: 100, clientY: 100 });
  fireEvent.click(img, { clientX: 102, clientY: 101 });
  expect(pressed("Show #2")).toBe(true);
});

it("flips on Space from the images, leaving a focused control its own Space", () => {
  mount();
  fireEvent.click(button("Open #1 larger"));
  // Focus starts on the images: Space goes to flip, then flips.
  fireEvent.keyDown(document.activeElement!, { key: " " });
  expect(pressed("Show #1")).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: " " });
  expect(pressed("Show #2")).toBe(true);
  inView("Flip (Space)").focus();
  expect(fireEvent.keyDown(document.activeElement!, { key: " " })).toBe(true);
  expect(pressed("Show #2")).toBe(true);
  // Pressed with the pointer, a control hands focus back to the images.
  fireEvent.mouseDown(inView("Flip (Space)"));
  fireEvent.keyDown(document.activeElement!, { key: " " });
  expect(pressed("Show #1")).toBe(true);
});

it("folds the aspects on a phone after voting, keeping the vote", () => {
  phone = true;
  mount();
  fireEvent.click(button("By aspect"));
  fireEvent.click(inView("Light: #2"));
  expect(pressed("By aspect")).toBe(true);
  expect(inView("By aspect")).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(inView("By aspect"));
  expect(inView("By aspect")).toHaveAttribute("aria-expanded", "false");
  expect(within(view()).queryByRole("button", { name: "Light: #2" })).toBeNull();
  expect(pressed("By aspect")).toBe(true);
  expect(said()).toEqual({ preference: "split", aspects: { light: "second" } });
});

it("adds an aspect from a menu Escape closes alone", () => {
  mount();
  fireEvent.click(button("By aspect"));
  fireEvent.click(inView("Aspect"));
  const menu = within(view()).getByRole("dialog", { name: "Add an aspect" });
  fireEvent.keyDown(view(), { key: "Escape" });
  expect(menu).not.toBeInTheDocument();
  fireEvent.click(inView("Aspect"));
  fireEvent.click(inView("Add texture"));
  expect(within(view()).queryByRole("dialog", { name: "Add an aspect" })).toBeNull();
  expect(inView("Texture: even")).toBeInTheDocument();
});

it("keeps routine notices off the larger view, and errors on it", () => {
  mount();
  fireEvent.click(button("Notify"));
  expect(screen.getByRole("status", { name: "Generation complete" })).toBeInTheDocument();
  fireEvent.click(button("Open #1 larger"));
  expect(screen.queryByRole("status", { name: "Generation complete" })).toBeNull();
  expect(screen.getByRole("status", { name: "Scan failed" })).toBeInTheDocument();
  fireEvent.click(inView("Close"));
  expect(screen.getByRole("status", { name: "Generation complete" })).toBeInTheDocument();
});
