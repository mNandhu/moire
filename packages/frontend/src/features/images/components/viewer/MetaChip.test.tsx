import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import { MetaChip } from "./GenPanel";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const chip = () => {
  render(<ToastProvider><MetaChip label="Seed" value={123} /></ToastProvider>);
  return screen.getByRole("button", { name: "Seed 123" });
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it("offers to copy on hover, copies the bare value and says so for a moment", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const seed = chip();
  fireEvent.pointerEnter(seed.parentElement!);
  await wait(300);
  expect(screen.getByRole("tooltip")).toHaveTextContent("Click to copy");
  fireEvent.click(seed);
  await wait(0);
  expect(writeText).toHaveBeenCalledWith("123");
  expect(screen.getByRole("tooltip")).toHaveTextContent("Copied");
  await wait(1600);
  expect(screen.getByRole("tooltip")).toHaveTextContent("Click to copy");
});

it("copies without the clipboard API, as over plain http, and says so with no hover", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
  let copied = "";
  document.execCommand = vi.fn(() => {
    copied = (document.activeElement as HTMLTextAreaElement).value;
    return true;
  });
  fireEvent.click(chip());
  await wait(0);
  expect(copied).toBe("123");
  expect(screen.getByRole("tooltip")).toHaveTextContent("Copied");
  await wait(1600);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
});
