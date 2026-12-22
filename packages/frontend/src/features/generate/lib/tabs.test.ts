import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationServer } from "@/test/conversationServer";
import type { Thread } from "../components/conversationState";
import { DEFAULT_FORM } from "./generateForm";

/** The channels open in the browser: a crashed page's go without a word. */
let open: Channel[] = [];
class Channel {
  onmessage?: (e: { data: unknown }) => void;
  constructor() { open.push(this); }
  postMessage(data: unknown) {
    const others = open.filter(c => c !== this);
    queueMicrotask(() => others.filter(c => open.includes(c)).forEach(c => c.onmessage?.({ data })));
  }
  close() { open = open.filter(c => c !== this); }
}
function storage(items = new Map<string, string>()) {
  return {
    items,
    get length() { return items.size; },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => { items.set(k, v); },
    removeItem: (k: string) => { items.delete(k); },
  };
}
type Session = InstanceType<typeof import("./threadSession").ThreadSession>;
type Page = { tab: ReturnType<typeof storage>; session: Session; channels: Channel[] };

let shared: ReturnType<typeof storage>;
beforeEach(() => {
  vi.useFakeTimers();
  open = [];
  shared = storage();
  const server = conversationServer();
  vi.stubGlobal("localStorage", shared);
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server.handle(url, init) ?? new Response("[]")));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const onto = (p: Pick<Page, "tab">) => vi.stubGlobal("sessionStorage", p.tab);
/** A page loaded in the tab `tab` is the session storage of: its own modules. */
async function load(tab = storage()): Promise<Page> {
  onto({ tab });
  vi.resetModules();
  const before = [...open];
  const { ThreadSession } = await import("./threadSession");
  const session = new ThreadSession(DEFAULT_FORM);
  session.start();
  return { tab, session, channels: open.filter(c => !before.includes(c)) };
}
async function pass(p: Page, ms = 3000) { onto(p); await vi.advanceTimersByTimeAsync(ms); }
async function write(p: Page, patch: Partial<Thread>) {
  onto(p);
  p.session.update(p.session.getSnapshot().threads[0].id, patch);
  await pass(p);
}
const shown = (p: Page) => p.session.getSnapshot().threads[0];
const copyOf = (p: Page) => load(storage(new Map(p.tab.items)));
/** Gone with no pagehide: a crash, or killed. */
function crash(p: Page) { p.session.stop(); p.channels.forEach(c => c.close()); }
async function reload(p: Page) {
  p.session.stop();
  (await import("./tabs")).noteTab(shared as unknown as Storage, p.session.tab, true);
  p.channels.forEach(c => c.close());
  return load(p.tab);
}
const turn = { id: 1, message: "a harbour", reply: "On a harbour" };

describe("a tab duplicated", () => {
  it("writes under a name of its own, the original's message kept", async () => {
    const a = await load();
    await write(a, { turns: [turn], text: "From the first" });
    const copy = await copyOf(a);
    await write(copy, { text: "From the copy" });
    expect(copy.session.tab).not.toBe(a.session.tab);
    await pass(a);
    const [again, copyAgain] = [await reload(a), await reload(copy)];
    expect(shown(again).text).toBe("From the first");
    expect(shown(copyAgain).text).toBe("From the copy");
  });

  it("never shows, nor takes, what the original is sending", async () => {
    const a = await load();
    await write(a, { turns: [turn], sending: { message: "on its way" } });
    const copy = await copyOf(a);
    expect(shown(copy).turns).toHaveLength(1);
    expect(shown(copy).sending).toBeUndefined();
    await pass(copy);
    expect(shown(copy).sending).toBeUndefined();
    // Closed, it takes nothing of the original's along.
    await reload(copy);
    expect(shown(await load()).sending).toBeUndefined();
    expect(shown(await reload(a)).sending).toMatchObject({ message: "on its way" });
  });

  it("is told apart however long the original was quiet", async () => {
    const a = await load();
    await write(a, { turns: [turn], text: "From the first" });
    vi.setSystemTime(Date.now() + 3 * 86_400_000);
    const copy = await copyOf(a);
    await pass(copy);
    expect(shown(copy).text).toBe("");
  });

  it("of one duplicated and gone: one of the two has its message, not both", async () => {
    const a = await load();
    await write(a, { turns: [turn], text: "half a thought" });
    crash(a);
    const b = await copyOf(a), c = await copyOf(a);
    await pass(b); await pass(c);
    expect([shown(b).text, shown(c).text].sort()).toEqual(["", "half a thought"]);
  });
});

describe("a tab brought back after a crash", () => {
  it("finds its message again at once, one cut off while it was sent too", async () => {
    const a = await load();
    await write(a, { turns: [turn], text: "half a thought", sending: { message: "on its way" } });
    crash(a);
    const back = await load(a.tab);
    await pass(back, 1100);
    expect(shown(back)).toMatchObject({ text: "half a thought", sending: { message: "on its way" } });
    // And keeps it from then on.
    const again = await reload(back);
    expect(shown(again)).toMatchObject({ text: "half a thought", sending: { message: "on its way" } });
  });

  it("keeps what was typed before that is known", async () => {
    const a = await load();
    await write(a, { turns: [turn], text: "half a thought" });
    crash(a);
    const back = await load(a.tab);
    await write(back, { text: "another" });
    expect(shown(back).text).toBe("another");
    // Left for the next one opened.
    expect(shown(await load()).text).toBe("half a thought");
  });
});

it("a reload has its message straight away, without asking", async () => {
  const a = await load();
  await write(a, { turns: [turn], text: "half a thought" });
  const again = await reload(a);
  expect(again.session.tab).toBe(a.session.tab);
  expect(shown(again).text).toBe("half a thought");
});

it("where tabs can't talk, a tab keeps its name and message", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const a = await load();
  await write(a, { turns: [turn], text: "half a thought" });
  crash(a);
  expect(shown(await load(a.tab)).text).toBe("half a thought");
});
