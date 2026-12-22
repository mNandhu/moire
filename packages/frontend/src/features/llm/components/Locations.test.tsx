import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Feedback, Region } from "../lib/llmApi";
import { Results } from "./FeedbackPanel";
import { Locations } from "./Locations";

// What an insight points at, lifted off the picture: the soft window until
// the real outlines arrive, then those.

const HAT: Region = [0.1, 0.1, 0.3, 0.2];
const EARS: Region[] = [[0.4, 0.1, 0.45, 0.2], [0.6, 0.1, 0.65, 0.2]];
const MASK = "data:image/png;base64,AAAA";
let answer: (v: unknown) => void;
let asked: string[];

const feedback = (extra: Partial<Feedback> = {}) => ({
  image_id: "lib:a/b c.png", at: 7, model: "local", summary: "", matched: [], unwanted: [], unchecked: [], fixes: [],
  missed: [
    { tag: "hat", verdict: "partial", note: "Seen", regions: [HAT] },
    { tag: "pointed_ears", verdict: "tagger_missed", note: "Both", regions: EARS },
  ],
  ...extra,
}) as unknown as Feedback;

beforeEach(() => {
  asked = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    asked.push(url);
    return new Promise((done) => { answer = (v) => done(new Response(JSON.stringify(v), { status: 200 })); });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function show(fb = feedback()) {
  const wrap = (children: ReactNode) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
  // The viewer's own copy of the picture (phones) needs no layout to draw on.
  return render(wrap(
    <div data-insight-scope>
      <div><img alt="" src="data:," data-insight-image={fb.image_id} /></div>
      <Locations fb={fb} viewer>{(chip) => <>{fb.missed.map((m) => <span key={m.tag}>{chip(m.regions)}</span>)}</>}</Locations>
    </div>,
  ));
}
const lifts = () => [...document.querySelectorAll<SVGElement>("svg[data-lift]")];
/** The layer being shown, not one fading out. */
const lit = () => lifts().filter((s) => !s.classList.contains("invisible")).map((s) => s.dataset.lift);
const active = () => document.querySelectorAll("[data-region=active]").length;

it("lights a soft window until the outlines arrive, then the real shapes", async () => {
  show();
  expect(lifts()).toHaveLength(0);
  fireEvent.focus(screen.getByRole("button", { name: "Locate hat" }));
  expect(lit()).toEqual(["window"]);
  await waitFor(() => expect(asked).toEqual(["/api/v1/llm/outlines/lib%3Aa/b%20c.png"]));
  await act(async () => answer({ ready: true, outlines: [{ box: HAT, bounds: HAT, mask: MASK }] }));
  await waitFor(() => expect(lit()).toEqual(["outline"]));
  // Once in the veil, once under the rim and glow.
  const shown = lifts().find((s) => s.dataset.lift === "outline")!;
  expect(shown.querySelectorAll(`image[href="${MASK}"]`)).toHaveLength(2);
  expect(shown.querySelector("rect")).toBeNull();
});

it("lights every place of a finding, softly where one has no outline", async () => {
  show();
  fireEvent.focus(screen.getByRole("button", { name: "Locate pointed ears" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await act(async () => answer({ ready: true, outlines: [{ box: EARS[1], bounds: EARS[1], mask: MASK }] }));
  await waitFor(() => expect(lit()).toEqual(["mixed"]));
  const shown = lifts().find((s) => s.dataset.lift === "mixed")!;
  expect(shown.querySelectorAll("rect")).toHaveLength(1);
  expect(active()).toBe(2);
});

it("stays on the soft window when outlines can't be had", async () => {
  show();
  fireEvent.focus(screen.getByRole("button", { name: "Locate hat" }));
  await waitFor(() => expect(asked).toHaveLength(1));
  await act(async () => answer({ ready: false, outlines: [] }));
  expect(lit()).toEqual(["window"]);
});

it("pins on click, moves with the focus, and Escape puts the picture back", () => {
  show();
  const hat = screen.getByRole("button", { name: "Locate hat" });
  fireEvent.click(hat);
  expect(hat.getAttribute("aria-pressed")).toBe("true");
  expect(lit()).toHaveLength(1);
  fireEvent.focus(screen.getByRole("button", { name: "Locate pointed ears" }));
  // One lit; the one it took over from fades behind it.
  expect(lit()).toHaveLength(1);
  expect(lifts()).toHaveLength(2);
  const escape = vi.fn();
  window.addEventListener("keydown", escape, { once: true });
  try {
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(escape).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", escape);
  }
  expect(lit()).toHaveLength(0);
  expect(active()).toBe(0);
  expect(hat.getAttribute("aria-pressed")).toBe("false");
});

it("points from anywhere on a finding's row, and only where it has a place", () => {
  const fb = feedback({ unwanted: [{ what: "blur", note: "Soft edges" }] as Feedback["unwanted"] });
  render(<QueryClientProvider client={new QueryClient()}>
    <div data-insight-scope>
      <div><img alt="" src="data:," data-insight-image={fb.image_id} /></div>
      <Locations fb={fb} viewer>{(_, spot) => <Results fb={fb} spot={spot} />}</Locations>
    </div>
  </QueryClientProvider>);
  const hat = screen.getByRole("button", { name: "Locate hat" });
  fireEvent.click(screen.getByText("Seen"));
  expect(hat.getAttribute("aria-pressed")).toBe("true");
  expect(lit()).toEqual(["window"]);
  // Its own button's click counts once.
  fireEvent.click(hat);
  expect(hat.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(screen.getByText("Soft edges"));
  expect(lit()).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Locate blur" })).toBeNull();
});

it("points at nothing for an outdated check", () => {
  show(feedback({ outdated: true }));
  expect(screen.queryByRole("button", { name: /^Locate/ })).toBeNull();
  expect(asked).toHaveLength(0);
});
