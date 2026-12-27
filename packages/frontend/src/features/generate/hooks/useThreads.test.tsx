import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { conversationServer } from "@/test/conversationServer";
import { newThread, type Thread } from "../lib/conversationState";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import { OLD_KEY, readThreads } from "../lib/threadStore";
import { useThreads, useThreadText } from "./useThreads";

let server: ReturnType<typeof conversationServer>;
const seed = (...threads: Thread[]) => localStorage.setItem(OLD_KEY, JSON.stringify(threads));
const thread = (id: number, extra: Partial<Thread> = {}) => ({ ...newThread(id, DEFAULT_FORM), name: `T${id}`, last: 100 - id, ...extra });

beforeEach(() => {
  vi.useFakeTimers();
  server = conversationServer();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server.handle(url, init)));
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function mount(visible = true, form: GenerateForm = DEFAULT_FORM) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(({ visible, form }) => useThreads(form, visible, false), { initialProps: { visible, form }, wrapper });
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

it("saves a change that arrives while Conversation is hidden, with the draft it had when shown", async () => {
  seed(thread(1));
  const { result, rerender } = mount(true, { ...DEFAULT_FORM, prompt: "1girl, rain" });
  await pass(1000);
  // Switched to Manual, which edits the same form.
  rerender({ visible: false, form: { ...DEFAULT_FORM, prompt: "manual edit" } });
  act(() => result.current.updateThread(1, { name: "Answered later" }));
  await pass(1000);
  expect(readThreads(DEFAULT_FORM)[0]).toMatchObject({ name: "Answered later", draft: { prompt: "1girl, rain" } });
  expect([...server.rows.values()][0].name).toBe("Answered later");
  expect(server.bodies.join()).not.toContain("manual edit");
});

it("shows what another device added while it is open, without a reload", async () => {
  const { result } = mount();
  await pass(100);
  const other = thread(1);
  server.handle(`/api/v1/llm/conversations/${other.key}`, { method: "POST", body: JSON.stringify({ rev: 0, last: 5, by: "other", parts: { name: { name: "Elsewhere" } } }) });
  await pass(6000);
  expect(result.current.threads.map(t => t.name)).toContain("Elsewhere");
});

it("keeps every conversation in memory, and says so, when nothing can be saved anywhere", async () => {
  seed(thread(1), thread(2), thread(3));
  server.state.down = true;
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  const { result } = mount();
  act(() => result.current.updateThread(1, { name: "Changed" }));
  await pass(1000);
  expect(result.current.threads.map(t => t.name)).toEqual(["Changed", "T2", "T3"]);
  expect(result.current.storage).toBe("full");
});

it("says storage is unavailable when even reaching it throws", async () => {
  server.state.down = true;
  const { result } = mount();
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
  act(() => result.current.updateThread(result.current.thread.id, { name: "Changed" }));
  await pass(1000);
  expect(result.current.storage).toBe("unavailable");
  expect(result.current.threads).toHaveLength(1);
});

it("draws nothing but the message box for a key typed, and saves the message all the same", async () => {
  seed(thread(1));
  const { result } = mount();
  await pass(100);
  const box = renderHook(() => useThreadText(result.current.session));
  const before = result.current;
  act(() => result.current.updateThread(1, { text: "softer light" }));
  expect(result.current).toBe(before);
  expect(box.result.current).toBe("softer light");
  // The next change of anything else brings it along.
  act(() => result.current.updateThread(1, { name: "Renamed" }));
  expect(result.current.thread).toMatchObject({ name: "Renamed", text: "softer light" });
  await pass(1000);
  expect(readThreads(DEFAULT_FORM)[0].text).toBe("softer light");
});
