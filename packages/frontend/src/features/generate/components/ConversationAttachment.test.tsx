import { act, render, screen } from "@testing-library/react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AttachedImage } from "./ConversationAttachment";
import { readPicture } from "../lib/pictures";

vi.mock("../lib/pictures", async original => ({ ...await original<typeof import("../lib/pictures")>(), readPicture: vi.fn() }));
vi.mock("@/features/images/lib/queries", () => ({ useThumbUrl: () => null }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { focusManager.setFocused(undefined); vi.useRealTimers(); vi.mocked(readPicture).mockReset(); });

const show = (mine: boolean) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false } } })}>
    <AttachedImage thread="t" attachment={{ picture: "p" }} mine={mine} className="h-4" />
  </QueryClientProvider>);
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const back = async () => {
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true); });
  await pass(100);
};

test("an image that never comes is given up on, and looked for again when the window is back", async () => {
  vi.mocked(readPicture).mockResolvedValue(null);
  show(false);
  await pass(60 * 60_000);
  const looks = vi.mocked(readPicture).mock.calls.length;
  expect(looks).toBeGreaterThan(20);
  await pass(60 * 60_000);
  expect(readPicture).toHaveBeenCalledTimes(looks);

  vi.mocked(readPicture).mockResolvedValue("AAAA");
  await back();
  expect(screen.getByRole("img", { name: "Attached image" })).toBeInTheDocument();
  await back();
  expect(readPicture).toHaveBeenCalledTimes(looks + 1);
});

test("one that stays on this device is looked for once", async () => {
  vi.mocked(readPicture).mockResolvedValue(null);
  show(true);
  await pass(60 * 60_000);
  await back();
  expect(readPicture).toHaveBeenCalledTimes(1);
});
