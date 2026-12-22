import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { newThread, storageKey, type Thread } from "../components/conversationState";
import { useThreads } from "./useThreads";

const forgetTrials = vi.fn(async (_keys?: (string | undefined)[]) => {});
vi.mock("../lib/trialsApi", () => ({ forgetTrials: (keys?: (string | undefined)[]) => forgetTrials(keys) }));

const stored = (): Thread[] => JSON.parse(localStorage.getItem(storageKey) ?? "[]");
const seed = (...threads: Thread[]) => localStorage.setItem(storageKey, JSON.stringify(threads));
const thread = (id: number, extra: Partial<Thread> = {}) => ({ ...newThread(id, DEFAULT_FORM), ...extra });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.removeItem(storageKey);
});

function mount(visible = true, form: GenerateForm = DEFAULT_FORM) {
  return renderHook(({ visible, form }) => useThreads(form, visible), { initialProps: { visible, form } });
}

it("saves a change that arrives while Conversation is hidden, with the draft it had when shown", () => {
  seed(thread(1));
  const shown = { ...DEFAULT_FORM, prompt: "1girl, rain" };
  const { result, rerender } = mount(true, shown);
  // Switched to Manual, which edits the same form.
  rerender({ visible: false, form: { ...DEFAULT_FORM, prompt: "manual edit" } });
  act(() => result.current.updateThread(1, { name: "Answered later" }));
  act(() => { vi.advanceTimersByTime(600); });
  expect(stored()[0].name).toBe("Answered later");
  expect(stored()[0].draft.prompt).toBe("1girl, rain");
});

const quota = () => new DOMException("full", "QuotaExceededError");

it("keeps every conversation in memory when nothing could be written", () => {
  seed(thread(1), thread(2), thread(3));
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw quota(); });
  const { result } = mount();
  act(() => result.current.updateThread(1, { name: "Changed" }));
  act(() => { vi.advanceTimersByTime(600); });
  expect(result.current.threads.map(t => t.id)).toEqual([1, 2, 3]);
  expect(result.current.storage).toBe("full");
});

it("drops the oldest from memory only once the rest were written, and says so until a reload", () => {
  seed(thread(1), thread(2), thread(3));
  const real = localStorage.setItem.bind(localStorage);
  let limit = Infinity;
  vi.spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
    if (JSON.parse(value).length > limit) throw quota();
    real(key, value);
  });
  const { result } = mount();
  limit = 2;
  act(() => result.current.updateThread(1, { name: "Changed" }));
  act(() => { vi.advanceTimersByTime(600); });
  expect(stored().map(t => t.id)).toEqual([1, 2]);
  expect(result.current.threads.map(t => t.id)).toEqual([1, 2]);
  expect(result.current.storage).toEqual({ dropped: 1 });
  // A later save that fits leaves the note up.
  act(() => result.current.updateThread(1, { name: "Again" }));
  act(() => { vi.advanceTimersByTime(600); });
  expect(result.current.storage).toEqual({ dropped: 1 });
});

it("says storage is unavailable when even reaching it throws", () => {
  const { result } = mount();
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
  act(() => result.current.updateThread(result.current.thread.id, { name: "Changed" }));
  act(() => { vi.advanceTimersByTime(600); });
  expect(result.current.storage).toBe("unavailable");
  expect(result.current.threads).toHaveLength(1);
});

it("deletes the server's trials of a conversation removed, deleted while shown or pushed out", () => {
  const [a, b, c] = [thread(1), thread(2), thread(3)];
  seed(a, b, c);
  const { result } = mount();
  forgetTrials.mockClear();
  act(() => result.current.removeThread(3));
  expect(forgetTrials).toHaveBeenLastCalledWith([c.key]);
  act(() => result.current.switchThread(result.current.threads[1], true));
  expect(forgetTrials).toHaveBeenLastCalledWith([a.key]);
  // Switching without deleting forgets nothing.
  forgetTrials.mockClear();
  act(() => result.current.switchThread(thread(9)));
  expect(forgetTrials).not.toHaveBeenCalled();
});
