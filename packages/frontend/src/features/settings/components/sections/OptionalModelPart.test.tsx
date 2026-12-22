import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import type { OptionalModelStatus } from "@/features/ai/lib/ai";
import { canOffer } from "@/features/ai/lib/ai";
import { OptionalModelPart } from "./OptionalModelPart";

// The download states the optional models (faces, insight outlines) share.

const status = (over: Partial<OptionalModelStatus["download"]> = {}, downloaded = false): OptionalModelStatus => ({
  model: "m", enabled: true, downloaded,
  download: { status: "idle", error: null, cancel_requested: false, done: null, total: null, ...over },
});

function show(s: OptionalModelStatus | undefined) {
  const run = vi.fn(async () => {});
  render(
    <MemoryRouter>
      <OptionalModelPart id="insight-outlines" title="Insight outlines" description="d" name="outline model" without="Soft until then." status={s} run={run}>
        <p>the switch</p>
      </OptionalModelPart>
    </MemoryRouter>,
  );
  return run;
}

it("offers the download, and the switch only once the model is there", () => {
  const run = show(status());
  expect(screen.getByText("Not downloaded. Soft until then.")).toBeTruthy();
  expect(screen.queryByText("the switch")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  expect(run).toHaveBeenCalledWith("download");
});

it("shows the progress while it downloads, and cancels", () => {
  const run = show(status({ status: "downloading", done: 10, total: 40 }));
  const bar = screen.getByRole("progressbar", { name: "Outline model download progress" });
  expect((bar as HTMLProgressElement).value).toBe(25);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(run).toHaveBeenCalledWith("download-cancel");
});

it("says why a download failed, and retries", () => {
  const run = show(status({ status: "error", error: "No connection" }));
  expect(screen.getByText("Download failed: No connection")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(run).toHaveBeenCalledWith("download");
});

it("shows the switch once downloaded", () => {
  show(status({ status: "done" }, true));
  expect(screen.getByText("Downloaded")).toBeTruthy();
  expect(screen.getByText("the switch")).toBeTruthy();
});

it("offers a model only when it is neither here nor on its way", () => {
  expect(canOffer(undefined)).toBe(false);
  expect(canOffer(status())).toBe(true);
  expect(canOffer(status({ status: "error" }))).toBe(true);
  expect(canOffer(status({ status: "downloading" }))).toBe(false);
  expect(canOffer(status({}, true))).toBe(false);
});
