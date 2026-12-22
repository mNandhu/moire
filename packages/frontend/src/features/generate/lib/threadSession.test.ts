import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationServer } from "@/test/conversationServer";
import { NEW_THREAD_NAME, newThread, threadLabel, type Pending, type Thread, type Turn } from "../components/conversationState";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { keepPicture, readPicture } from "./pictures";
import { ThreadSession } from "./threadSession";
import { OLD_KEY, readThreads, writeStored } from "./threadStore";
import { NOT_SYNCED } from "./threadSync";

/** Two devices and a server: each device its own browser store, run in
 * turns, all the way to rest. */
let server: ReturnType<typeof conversationServer>;
class Memory {
  items = new Map<string, string>();
  limit = Infinity;
  get length() { return this.items.size; }
  key(i: number) { return [...this.items.keys()][i] ?? null; }
  getItem(k: string) { return this.items.get(k) ?? null; }
  setItem(k: string, v: string) {
    const rest = [...this.items].reduce((n, [key, x]) => key === k ? n : n + x.length, 0);
    if (rest + v.length > this.limit) throw new DOMException("full", "QuotaExceededError");
    this.items.set(k, String(v));
  }
  removeItem(k: string) { this.items.delete(k); }
  clear() { this.items.clear(); }
  text() { return [...this.items.values()].join("\n"); }
}
class Device {
  store = new Memory();
  session!: ThreadSession;
  form: GenerateForm;
  constructor(form: GenerateForm = DEFAULT_FORM) { this.form = form; }
  use() { vi.stubGlobal("localStorage", this.store); }
  /** Opens the page, as a load or a reload does. */
  async load() {
    this.use();
    this.session = new ThreadSession(this.form);
    await this.sync();
    return this;
  }
  /** What a poll does, then every timer and answer to its end. */
  async sync() {
    this.use();
    try {
      const r = await fetch("/api/v1/llm/conversations");
      this.session.rows(await r.json());
    } catch { /* Offline. */ }
    await this.rest();
  }
  async rest() {
    this.use();
    await vi.advanceTimersByTimeAsync(3000);
  }
  get thread() { return this.session.getSnapshot().threads[0]; }
  get threads() { return this.session.getSnapshot().threads; }
  async update(patch: Parameters<ThreadSession["update"]>[1], id = this.thread.id) {
    this.use();
    this.session.update(id, patch);
    await this.rest();
  }
  async say(message: string, more: Partial<Turn> = {}) {
    await this.update(t => ({
      name: t.name === NEW_THREAD_NAME ? message : t.name,
      turns: [...t.turns, { message, reply: `On ${message}`, ...more }],
    }));
  }
  async open(name: string) {
    this.use();
    const row = this.threads.find(t => threadLabel(t) === name)!;
    void this.session.open(row.id).then(t => this.session.switchTo(t!));
    await this.rest();
  }
  messages = () => this.thread.turns.map(t => t.elsewhere ? "(private)" : t.message);
}
const kept = (device: Device) => { device.use(); return readThreads(DEFAULT_FORM); };
const seen = () => server.bodies.join("\n") + JSON.stringify([...server.rows].map(([k, r]) => [k, r.name, [...r.parts]]));

beforeEach(() => {
  vi.useFakeTimers();
  server = conversationServer();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server.handle(url, init) ?? new Response("[]")));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Two devices with one conversation open on both. */
async function pair(first = "a harbour") {
  const a = await new Device().load(), b = await new Device().load();
  await a.say(first);
  await b.sync();
  await b.open(first);
  return { a, b };
}

describe("one list on every device", () => {
  it("shows a conversation made on another device, its turns read when it is opened", async () => {
    const a = await new Device().load(), b = await new Device().load();
    a.use(); a.session.setForm({ ...DEFAULT_FORM, prompt: "harbour, boats" });
    await a.say("a harbour");
    await b.sync();
    const row = b.threads.find(t => t.name === "a harbour")!;
    expect(row).toMatchObject({ stub: true, turns: [] });
    await b.open("a harbour");
    expect(b.messages()).toEqual(["a harbour"]);
    expect(b.thread.stub).toBeUndefined();
    // Its recipe too, and nothing of the empty stand-in goes back.
    expect(b.thread.draft.prompt).toBe("harbour, boats");
    const sent = server.bodies.length;
    await b.sync(); await a.sync();
    expect(server.bodies.length).toBe(sent);
    expect(a.thread.elsewhere).toBeUndefined();
  });

  it("drops an untouched new conversation when it is left, not one with a recipe", async () => {
    const { a } = await pair();
    a.use();
    a.session.switchTo(newThread(50, DEFAULT_FORM));
    await a.rest();
    a.session.switchTo(newThread(51, DEFAULT_FORM));
    a.session.setForm({ ...DEFAULT_FORM, prompt: "rain" });
    await a.open("a harbour");
    expect(a.threads.map(t => t.id)).not.toContain(50);
    expect(a.threads.map(t => t.id)).toContain(51);
  });

  it("doesn't list an untouched new conversation", async () => {
    await new Device().load();
    expect(server.rows.size).toBe(0);
  });

  it("renames one only listed so far", async () => {
    const { a } = await pair();
    const c = await new Device().load();
    await c.update({ name: "Port" }, c.threads.find(t => t.name === "a harbour")!.id);
    await a.sync();
    expect(a.thread.name).toBe("Port");
    expect(a.messages()).toEqual(["a harbour"]);
  });

  it("keeps the turns of both when each adds one at once", async () => {
    const { a, b } = await pair();
    await b.say("from the phone");
    await a.say("from the desk");
    await b.sync();
    await a.sync();
    expect([...a.messages()].sort()).toEqual(["a harbour", "from the desk", "from the phone"]);
    expect(b.messages()).toEqual(a.messages());
    expect(new Set(a.thread.turns.map(t => t.id)).size).toBe(3);
  });

  it("keeps both turns when their ids would have been the same", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { a, b } = await pair();
    server.state.down = true;
    // The same second on both, and the same draw but for its last part.
    await a.say("one");
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    await b.say("two");
    server.state.down = false;
    await a.sync(); await b.sync(); await a.sync();
    expect([...a.messages()].sort()).toEqual(["a harbour", "one", "two"]);
    expect(b.messages()).toEqual(a.messages());
  });

  it("takes a turn edited away on one device from the other", async () => {
    const { a, b } = await pair();
    await a.say("rain");
    await b.sync();
    await b.update(t => ({ turns: t.turns.slice(0, -1) }));
    await a.sync();
    expect(a.messages()).toEqual(["a harbour"]);
  });

  it("sends a write again when its answer was lost, without doubling it", async () => {
    const { a, b } = await pair();
    server.state.loseAnswer = true;
    await a.say("rain");
    await a.sync();
    await b.sync();
    expect(b.messages()).toEqual(["a harbour", "rain"]);
    expect(a.messages()).toEqual(["a harbour", "rain"]);
  });

  it("goes on offline, and sends it once the server is back", async () => {
    const { a, b } = await pair();
    server.state.down = true;
    await a.say("rain");
    expect(a.messages()).toEqual(["a harbour", "rain"]);
    // A reload meanwhile loses nothing.
    await a.load();
    expect(a.messages()).toEqual(["a harbour", "rain"]);
    server.state.down = false;
    await a.sync(); await b.sync();
    expect(b.messages()).toEqual(["a harbour", "rain"]);
    expect(a.session.getSnapshot().storage).toBeUndefined();
  });

  it("sends all of it again to a server that lost it", async () => {
    const { a } = await pair();
    server.rows.clear();
    await a.sync(); await a.sync();
    const c = await new Device().load();
    await c.open("a harbour");
    expect(c.messages()).toEqual(["a harbour"]);
  });

  it("gives an image one number everywhere when two devices numbered at once", async () => {
    const { a, b } = await pair();
    server.state.down = true;
    await a.update(t => ({ numbers: { ...t.numbers, x: 1 } }));
    await b.update(t => ({ numbers: { ...t.numbers, y: 1 }, turns: [...t.turns, { message: "", reply: "Using the prompt, settings and seed of #1", took: "y", recipe: true }] }));
    server.state.down = false;
    await a.sync(); await b.sync(); await a.sync();
    expect(a.thread.numbers).toEqual({ x: 1, y: 2 });
    expect(b.thread.numbers).toEqual(a.thread.numbers);
    expect(b.thread.turns[1].reply).toBe("Using the prompt, settings and seed of #2");
  });
});

describe("the same part changed on two devices at once", () => {
  const changes = [{ field: "Prompt" as const, before: "", after: "rain" }];
  const open = (id: number): Pending => ({ options: [{ reply: "Rain", title: "", changes, dropped: [], images: [], calls: [] }], base: DEFAULT_FORM, option: 0, skipped: [], turn: id });
  /** Both hold turn 2's proposal, open. */
  async function proposed() {
    const { a, b } = await pair();
    await a.say("rain", { reply: "" });
    await a.update(t => ({ pending: open(t.turns[1].id!) }));
    await b.sync();
    expect(b.thread.pending?.options[0].changes).toEqual(changes);
    return { a, b };
  }
  const settle = (done: Partial<Turn>) => (t: Thread) => ({ pending: undefined, turns: t.turns.map((x, i) => i === 1 ? { ...x, reply: "Rain", changes, ...done } : x) });

  it("lets an applied proposal stand over a dismissed one, whoever is first", async () => {
    for (const first of ["applied", "dismissed"] as const) {
      server = conversationServer();
      const { a, b } = await proposed();
      server.state.down = true;
      await a.update(settle(first === "applied" ? { recipe: true } : { dismissed: true }));
      await b.update(settle(first === "applied" ? { dismissed: true } : { recipe: true }));
      server.state.down = false;
      await a.sync(); await b.sync(); await a.sync();
      for (const d of [a, b]) {
        expect(d.thread.turns[1]).toMatchObject({ recipe: true });
        expect(d.thread.turns[1].dismissed).toBeUndefined();
        expect(d.thread.pending).toBeUndefined();
      }
    }
  });

  it("keeps an open proposal of each, one worked on after the other", async () => {
    const { a, b } = await pair();
    server.state.down = true;
    for (const d of [a, b]) {
      await d.say(d === a ? "rain" : "snow", { reply: "" });
      await d.update(t => ({ pending: open(t.turns[1].id!) }));
    }
    server.state.down = false;
    await a.sync(); await b.sync(); await a.sync();
    const mine = a.thread.turns.find(t => t.message === "rain")!.id;
    expect(a.thread.pending?.turn).toBe(mine);
    await a.update(t => ({ pending: undefined, turns: t.turns.map(x => x.id === mine ? { ...x, reply: "Rain", changes, dismissed: true } : x) }));
    expect(a.thread.pending?.turn).toBe(a.thread.turns.find(t => t.message === "snow")!.id);
  });

  it("lets an edit stand over a delete, and keeps verdicts and comparisons of both", async () => {
    const { a, b } = await pair();
    const brief = (verdicts: object[]) => [{ id: 0, created: 1, brief: { keep: [], change: [], avoid: [], concerns: [], verdicts } }] as unknown as Thread["branches"];
    const verdict = (image: string, verdict: string) => ({ id: image.length, image, verdict, source: "user", text: "" });
    const judged = (id: string, second: string) => ({ id, first: "x", second, branch: 0, effect: "better", at: 5 }) as unknown as NonNullable<Thread["comparisons"]>[number];
    await a.update({ branches: brief([verdict("x", "works")]) });
    await b.sync();
    server.state.down = true;
    await a.update({ branches: brief([]), comparisons: [judged("event-one", "y")] });
    await b.update({ branches: brief([verdict("x", "off"), verdict("yy", "works")]), comparisons: [judged("event-two", "z")] });
    server.state.down = false;
    await a.sync(); await b.sync(); await a.sync();
    for (const d of [a, b]) {
      expect(d.thread.branches?.[0].brief.verdicts.map(v => [v.image, v.verdict]).sort()).toEqual([["x", "off"], ["yy", "works"]]);
      expect(d.thread.comparisons?.map(c => c.id).sort()).toEqual(["event-one", "event-two"]);
    }
  });
});

describe("the recipe", () => {
  const form = (prompt: string) => ({ ...DEFAULT_FORM, prompt });

  it("is offered, never put in place, on the device in use", async () => {
    const { a, b } = await pair();
    a.use(); a.session.setForm(form("theirs"));
    await a.rest();
    b.use(); b.session.setForm(form("mine"));
    await b.sync();
    expect(b.thread.elsewhere?.draft.prompt).toBe("theirs");
    expect(b.session.followsDesk()).toBe(false);
    expect(b.session.takeElsewhere().draft.prompt).toBe("theirs");
    expect(b.thread.elsewhere).toBeUndefined();
  });

  it("can follow on a device nobody touched, whose own didn't change", async () => {
    const { a, b } = await pair();
    a.use(); a.session.setForm(form("theirs"));
    await a.rest();
    await b.sync();
    expect(b.session.followsDesk()).toBe(true);
  });

  it("is the latest when a conversation is opened again", async () => {
    const { a, b } = await pair();
    b.use(); b.session.switchTo(newThread(99, DEFAULT_FORM));
    await b.rest();
    a.use(); a.session.setForm(form("theirs"));
    await a.rest();
    await b.sync();
    await b.open("a harbour");
    expect(b.thread.draft.prompt).toBe("theirs");
  });

  it("doesn't count what the page fills in as a change", async () => {
    const { a } = await pair();
    const before = server.bodies.length;
    a.use(); a.session.setForm({ ...DEFAULT_FORM, checkpoint: "model.safetensors" });
    await a.rest();
    expect(server.bodies.slice(before).join()).not.toContain("model.safetensors");
  });
});

describe("a private turn", () => {
  const SECRET = "hushhush";
  const priv = { private: true, reply: SECRET, changes: [{ field: "Prompt" as const, before: "", after: SECRET }] };

  it("leaves only its place, and is whole where it was written", async () => {
    const { a, b } = await pair();
    await a.say(SECRET, priv);
    await a.say("after");
    await b.sync();
    expect(seen()).not.toContain(SECRET);
    expect(b.messages()).toEqual(["a harbour", "(private)", "after"]);
    expect(a.messages()).toEqual(["a harbour", SECRET, "after"]);
    // A reload, and what the other adds, leave it whole.
    await b.say("on the phone");
    await a.load();
    expect(a.messages()).toEqual(["a harbour", SECRET, "after", "on the phone"]);
    expect(b.store.text()).not.toContain(SECRET);
  });

  it("keeps its name, and a message taken back leaves the name behind", async () => {
    const a = await new Device().load(), b = await new Device().load();
    await a.say(SECRET, { private: true });
    await b.sync();
    expect(threadLabel(b.threads.find(t => t.stub)!)).toBe("Private conversation");
    await a.update(t => ({ turns: t.turns.slice(0, -1) }));
    await a.say("open");
    expect(seen()).not.toContain(SECRET);
    // Named by the user since, it is no secret.
    await a.update({ name: "Mine" });
    await b.sync();
    expect(b.threads.some(t => t.name === "Mine")).toBe(true);
  });

  it("holds back all that goes on from it once applied: turns, batches, the recipe", async () => {
    const { a, b } = await pair();
    await a.say(SECRET, { ...priv, recipe: true });
    a.use(); a.session.setForm({ ...DEFAULT_FORM, prompt: SECRET });
    await a.say("", { reply: "", batch: { id: 5, created: 1, recipe: { ...DEFAULT_FORM, prompt: SECRET }, outputs: ["L1:out.png"] } });
    await a.update(t => ({ numbers: { ...t.numbers, "L1:out.png": 1 }, turns: [...t.turns, { message: "", reply: "Continuing from #1", took: "L1:out.png", recipe: true }] }));
    await a.say("three steps on", { reply: SECRET });
    await b.sync();
    expect(seen()).not.toContain(SECRET);
    expect(seen()).not.toContain("L1:out.png");
    expect(b.messages()).toEqual(["a harbour", "(private)", "(private)", "(private)", "(private)"]);
    // What the other device adds is its own to share, and numbers don't collide.
    await b.say("mine", { reply: "Hello" });
    await b.update(t => ({ numbers: { ...t.numbers, other: Math.max(0, t.top ?? 0) + 1 } }));
    await a.sync();
    expect(a.messages().slice(-1)).toEqual(["mine"]);
    expect(a.thread.numbers).toEqual({ "L1:out.png": 1, other: 2 });
  });

  it("holds back a recipe edited while Private turn was on, sent or not", async () => {
    const { a, b } = await pair();
    await a.update(t => ({ draftMemory: { ...t.draftMemory, private: true } }));
    a.use(); a.session.setForm({ ...DEFAULT_FORM, prompt: SECRET });
    await a.rest();
    // Turned off again, nothing sent: the recipe still holds the words.
    await a.update(t => ({ draftMemory: { ...t.draftMemory, private: false } }));
    await a.say("open", { message: "", reply: "", edits: ["Prompt +" + SECRET] });
    await a.say("next");
    await b.sync();
    expect(seen()).not.toContain(SECRET);
    expect(b.messages()).toEqual(["a harbour", "(private)", "(private)"]);
  });

  it("shares the recipe again when Private turn is turned off with nothing changed", async () => {
    const { a } = await pair();
    await a.update({ draftMemory: { private: true } });
    await a.update({ draftMemory: { private: false } });
    a.use(); a.session.setForm({ ...DEFAULT_FORM, prompt: "open" });
    await a.rest();
    expect(seen()).toContain('"prompt":"open"');
  });

  it("holds back the edits logged beside it", async () => {
    const { a } = await pair();
    await a.update(t => ({ turns: [...t.turns, { message: "", reply: "", edits: [SECRET] }, { message: SECRET, reply: "", private: true }] }));
    expect(seen()).not.toContain(SECRET);
    // The message taken back, they stay behind all the same.
    await a.update(t => ({ turns: t.turns.slice(0, -1) }));
    expect(seen()).not.toContain(SECRET);
  });

  it("holds back a brief's part it wrote over another device's", async () => {
    const { a, b } = await pair();
    const feel = (text: string, turn: number) => () => ({ branches: [{ id: 0, created: 1, brief: {
      feel: { id: 1, text, source: "chat" as const, turn }, keep: [], change: [], avoid: [], concerns: [], verdicts: [],
    } }] }) as Partial<Thread>;
    await b.update(t => feel("calm", t.turns[0].id!)());
    await a.sync();
    await a.say(SECRET, { private: true });
    await a.update(t => feel(SECRET, t.turns[1].id!)());
    await b.sync();
    expect(seen()).not.toContain(SECRET);
    expect(b.thread.branches?.[0].brief.feel?.text).toBe("calm");
    expect(a.thread.branches?.[0].brief.feel?.text).toBe(SECRET);
  });

  it("holds back an open proposal, and one a later message settled", async () => {
    const { a } = await pair();
    const pending = (id: number): Pending => ({ options: [{ reply: SECRET, title: "", changes: [], dropped: [], images: [], calls: [] }], base: { ...DEFAULT_FORM, prompt: SECRET }, option: 0, skipped: [], turn: id });
    await a.say(SECRET, { private: true, reply: "" });
    await a.update(t => ({ pending: pending(t.turns[1].id!) }));
    await a.update(t => ({ pending: undefined, turns: [t.turns[0], { ...t.turns[1], dismissed: true }, { message: "next", reply: "", reopens: { turn: t.turns[1], pending: pending(t.turns[1].id!) } }] }));
    expect(seen()).not.toContain(SECRET);
    expect(seen()).toContain("next");
  });

  it("is kept when another device takes its place away", async () => {
    const { a, b } = await pair();
    await a.say(SECRET, { private: true });
    await b.sync();
    await b.update(t => ({ turns: t.turns.filter(x => !x.elsewhere) }));
    await a.sync();
    expect(a.messages()).toEqual(["a harbour", SECRET]);
  });

  it("is taken off the server when a turn already there turns private, with what followed", async () => {
    const { a, b } = await pair();
    await a.say("hushhush", { recipe: true, changes: [{ field: "Prompt", before: "", after: "hushhush" }] });
    await a.say("after hushhush");
    await b.sync();
    await a.update(t => ({ turns: t.turns.map((x, i) => i === 1 ? { ...x, private: true } : x) }));
    await b.sync();
    expect(b.messages()).toEqual(["a harbour", "(private)", "(private)"]);
    expect(JSON.stringify([...server.rows.values()].map(r => [...r.parts]))).not.toContain("hushhush");
  });

  it("is held back with what an old conversation doesn't say the origin of", async () => {
    const a = new Device();
    a.store.setItem(OLD_KEY, JSON.stringify([{ ...newThread(1, DEFAULT_FORM), name: SECRET, last: 5, draft: { ...DEFAULT_FORM, prompt: SECRET }, numbers: { "L1:gone.png": 1 }, turns: [
      { id: 1, message: "open", reply: "" },
      // Logged beside the private turn: before edits said so.
      { id: 2, message: "", reply: "", edits: [SECRET] }, { id: 3, message: SECRET, reply: "", private: true },
      { id: 4, message: "after", reply: SECRET },
    ] }]));
    await a.load();
    expect(seen()).not.toContain(SECRET);
    expect(seen()).not.toContain("gone.png");
    expect(seen()).toContain('"message":"open"');
    expect(a.store.getItem(OLD_KEY)).toBeNull();
    expect(a.messages()).toEqual(["open", "", SECRET, "after"]);
  });

  it("never sends what is still in the box or on its way", async () => {
    const { a } = await pair();
    await a.update({ text: SECRET, sending: { message: SECRET } });
    expect(seen()).not.toContain(SECRET);
    await a.load();
    expect(a.thread).toMatchObject({ text: SECRET, sending: { message: SECRET } });
  });
});

describe("two tabs of a browser", () => {
  it("each keep the other's private turns, whole", async () => {
    const a = await new Device().load();
    await a.say("a harbour");
    const tab = new Device();
    tab.store = a.store;
    await tab.load();
    await a.say("hushhush", { private: true });
    // The server tells the tab first: only a place, never written over the turn.
    await tab.sync();
    await tab.say("from the tab");
    await a.sync();
    expect(kept(a)[0].turns.map(t => t.message)).toEqual(["a harbour", "hushhush", "from the tab"]);
    expect(tab.messages()).toEqual(["a harbour", "hushhush", "from the tab"]);
    expect(seen()).not.toContain("hushhush");
  });
});

it("never writes a private turn's place over the turn itself", async () => {
  const a = await new Device().load();
  await a.say("hushhush", { private: true });
  const t = a.thread;
  const place = { ...t, turns: [{ id: t.turns[0].id, order: 1, message: "", reply: "", private: true, elsewhere: true }] };
  a.use();
  expect(writeStored(a.store as unknown as Storage, place, NOT_SYNCED, new Map())).toBeUndefined();
  expect(kept(a)[0].turns[0].message).toBe("hushhush");
});

describe("deleting", () => {
  it("reaches a device that has it, and an old copy can't bring it back", async () => {
    const { a, b } = await pair();
    const old = new Map(b.store.items);
    a.use();
    a.session.switchTo(newThread(77, DEFAULT_FORM), true);
    await a.rest();
    b.use(); b.session.switchTo(newThread(78, DEFAULT_FORM));
    await b.sync();
    expect(b.threads.map(t => t.name)).toEqual([NEW_THREAD_NAME]);
    // Away since before the delete, with a change of its own to send.
    const c = new Device();
    c.store.items = old;
    await c.load();
    await c.sync(); await a.sync();
    expect(a.threads.map(t => t.name)).toEqual([NEW_THREAD_NAME]);
    expect([...server.rows.values()].every(r => r.deleted)).toBe(true);
  });

  it("says the one shown is gone, and keeps what only this device had", async () => {
    const { a, b } = await pair();
    await b.say("hushhush", { private: true });
    const c = await new Device().load();
    await c.open("a harbour");
    a.use();
    a.session.switchTo(newThread(77, DEFAULT_FORM), true);
    await a.rest();
    await b.sync(); await c.sync();
    expect(c.thread.gone).toBe("empty");
    expect(b.thread.gone).toBe("kept");
    expect(b.messages()).toEqual(["a harbour", "hushhush"]);
    await b.load();
    expect(b.thread.gone).toBe("kept");
    b.use(); b.session.keep(b.thread.id);
    await b.rest();
    await a.sync();
    expect(a.threads.some(t => t.stub && t.name === "a harbour")).toBe(true);
    expect(seen()).not.toContain("hushhush");
  });

  it("waits for the server when it can't be reached, out of the list meanwhile", async () => {
    const { a, b } = await pair();
    b.use(); b.session.switchTo(newThread(78, DEFAULT_FORM));
    server.state.down = true;
    b.session.remove(b.threads.find(t => t.name === "a harbour")!.id);
    await b.rest();
    server.state.down = false;
    await b.load();
    expect(b.threads.some(t => t.name === "a harbour")).toBe(false);
    await a.sync();
    expect(a.thread.gone).toBe("empty");
  });
});

describe("moving from the one old entry", () => {
  const old = (...threads: Partial<Thread>[]) => JSON.stringify(threads.map((t, i) => {
    return { ...newThread(i + 1, DEFAULT_FORM), key: undefined, last: 10 - i, turns: [{ id: 1, message: `Message ${i}`, reply: "" }], name: `Thread ${i}`, ...t };
  }));

  it("uploads each once, and lets go of the entry when they are safe", async () => {
    const a = new Device();
    a.store.setItem(OLD_KEY, old({}, {}, { name: "hushhush", turns: [{ id: 1, message: "hushhush", reply: "", private: true }, { id: 2, message: "open", reply: "" }] }));
    await a.load();
    expect(a.store.getItem(OLD_KEY)).toBeNull();
    expect(server.rows.size).toBe(3);
    expect(seen()).not.toContain("hushhush");
    expect(a.threads.map(t => t.name)).toEqual(["Thread 0", "Thread 1", "hushhush"]);
    await a.load();
    expect(a.threads.map(t => t.name)).toEqual(["Thread 0", "Thread 1", "hushhush"]);
    expect(kept(a)[2].turns.map(t => t.message)).toEqual(["hushhush", "open"]);
  });

  it("keeps the entry while the server can't be reached or refuses, and goes on later", async () => {
    const a = new Device();
    a.store.setItem(OLD_KEY, old({}, {}));
    server.state.down = true;
    await a.load();
    expect(JSON.parse(a.store.getItem(OLD_KEY)!)).toHaveLength(2);
    expect(a.messages()).toEqual(["Message 0"]);
    server.state.down = false;
    await a.load();
    expect(a.store.getItem(OLD_KEY)).toBeNull();
    expect(server.rows.size).toBe(2);
  });

  it("is safe cut off half way, and by another tab at once", async () => {
    const a = new Device();
    a.store.setItem(OLD_KEY, old({}, {}));
    const before = a.store.getItem(OLD_KEY)!;
    server.state.loseAnswer = true;
    await a.load();
    // The same entry read again, as a tab that opened with it would.
    const tab = new Device();
    tab.store.setItem(OLD_KEY, before);
    await tab.load();
    await a.load();
    expect(server.rows.size).toBe(2);
    expect([...server.rows.values()].map(r => [...r.parts.keys()].filter(k => k.startsWith("turn:")).length)).toEqual([1, 1]);
  });

  it("keeps a private one in the entry until there is room for it", async () => {
    const a = new Device();
    const text = "hushhush ".repeat(200);
    a.store.setItem(OLD_KEY, old({ turns: [{ id: 1, message: text, reply: "", private: true }] }));
    a.store.limit = a.store.getItem(OLD_KEY)!.length + 300;
    await a.load();
    expect(a.store.getItem(OLD_KEY)).toContain("hushhush");
    expect(a.session.getSnapshot().storage).toBe("full");
    a.store.limit = Infinity;
    await a.load();
    expect(a.store.getItem(OLD_KEY)).toBeNull();
    expect(a.messages()).toEqual([text]);
  });
});

describe("a full browser", () => {
  it("lets go of conversations the server has whole, never of a private one, and deletes none", async () => {
    const a = await new Device().load();
    const long = "word ".repeat(400);
    for (const name of ["one", "two", "three"]) {
      await a.say(name, name === "one" ? { reply: long, private: true } : { reply: long });
      a.use(); a.session.switchTo(newThread(Date.now(), DEFAULT_FORM));
      await a.rest();
    }
    const used = a.store.text().length;
    a.store.limit = used + 1500;
    await a.say("four", { reply: long });
    expect(a.session.getSnapshot().storage).toBeUndefined();
    expect(a.threads.find(t => t.name === "two")).toMatchObject({ stub: true });
    expect(a.threads.find(t => t.name === "one")?.stub).toBeUndefined();
    expect(server.rows.size).toBe(4);
    await a.open("two");
    expect(a.thread.turns[0].reply).toBe(long);
  });

  it("says so only when something is nowhere else", async () => {
    const a = await new Device().load();
    a.store.limit = 10;
    await a.say("a harbour");
    // The server has it: nothing to worry about.
    expect(a.session.getSnapshot().storage).toBeUndefined();
    await a.say("quiet", { private: true });
    expect(a.session.getSnapshot().storage).toBe("full");
  });

  it("says when the server won't take a part, and doesn't ask it again", async () => {
    const { a } = await pair();
    server.state.refuse = part => part.startsWith("turn:");
    await a.say("rain");
    expect(a.session.getSnapshot().storage).toBe("refused");
    const n = server.bodies.length;
    await a.sync(); await a.sync();
    expect(server.bodies.length).toBe(n);
    expect(a.messages()).toEqual(["a harbour", "rain"]);
  });
});

describe("images of one's own", () => {
  // Each test its own: this browser's copies outlive a conversation server.
  let n = 0;
  const image = () => (++n).toString(16).padStart(32, "0");
  const add = async (device: Device, picture: string) => { await keepPicture(device.thread.key!, picture, btoa("webp")); return { attachment: { picture } }; };

  it("follow the turn that names them to the server, and go with it", async () => {
    const { a, b } = await pair();
    const id = image();
    await a.say("like this", await add(a, id));
    expect([...server.pictures]).toEqual([`${a.thread.key}/${id}`]);
    await b.sync();
    expect(b.thread.turns[1].attachment).toEqual({ picture: id });
    await b.update(t => ({ turns: t.turns.slice(0, 1) }));
    expect(server.pictures.size).toBe(0);
  });

  it("are sent again when they didn't get there", async () => {
    const { a } = await pair();
    const id = image();
    server.state.noPictures = true;
    await a.say("like this", await add(a, id));
    expect(server.pictures.size).toBe(0);
    server.state.noPictures = false;
    await a.sync();
    expect(server.pictures.size).toBe(1);
    const sent = server.bodies.length;
    await a.sync();
    expect(server.bodies.length).toBe(sent);
  });

  it("stay on this device with a private turn, and what goes on from one", async () => {
    const { a, b } = await pair();
    const first = image(), then = image(), typed = image();
    const applied = { recipe: true, changes: [{ field: "Prompt" as const, before: "", after: "rain" }] };
    await a.say("hush", { private: true, ...applied, ...await add(a, first) });
    await a.say("and this", await add(a, then));
    await a.update({ staged: (await add(a, typed)).attachment });
    await b.sync();
    expect(b.messages()).toEqual(["a harbour", "(private)", "(private)"]);
    expect(server.pictures.size).toBe(0);
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).join("\n");
    for (const id of [first, then, typed]) {
      expect(seen()).not.toContain(id);
      expect(asked).not.toContain(id);
      expect(b.store.text()).not.toContain(id);
    }
    // Here still, after a reload too.
    await a.load();
    expect(a.thread.turns.map(t => t.attachment)).toEqual([undefined, { picture: first }, { picture: then }]);
    expect(a.thread.staged).toEqual({ picture: typed });
  });

  it("leave the server when their turn turns private", async () => {
    const { a } = await pair();
    await a.say("like this", await add(a, image()));
    expect(server.pictures.size).toBe(1);
    await a.update(t => ({ turns: t.turns.map((x, i) => i ? { ...x, private: true } : x) }));
    expect(server.pictures.size).toBe(0);
  });

  it("go on with a conversation kept after it was deleted elsewhere", async () => {
    const { a, b } = await pair();
    const id = image();
    await a.say("like this", await add(a, id));
    const was = a.thread.key!;
    await a.update({ text: "half a thought" });
    await b.sync();
    b.use();
    b.session.switchTo(newThread(99, DEFAULT_FORM));
    b.session.remove(b.threads.find(t => t.key === was)!.id);
    await b.rest();
    expect(server.pictures.size).toBe(0);
    // The two pages share this browser store in the test: put back as `a` has it.
    await keepPicture(was, id, btoa("webp"));
    await a.sync();
    expect(a.thread.gone).toBe("kept");
    a.use(); a.session.keep(a.thread.id);
    await a.rest();
    expect(a.thread.key).not.toBe(was);
    expect([...server.pictures]).toEqual([`${a.thread.key}/${id}`]);
    expect(await readPicture(a.thread.key!, id, true)).toBe(btoa("webp"));
  });
});
