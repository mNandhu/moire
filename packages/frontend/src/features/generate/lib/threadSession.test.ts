import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conversationServer } from "@/test/conversationServer";
import { NEW_THREAD_NAME, newThread, threadLabel, type Pending, type Thread, type Turn } from "../components/conversationState";
import { branchesOf, foldUpdate, setVerdict } from "./brief";
import { loadDraft } from "./generateDraft";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { keepPicture, readPicture } from "./pictures";
import { ThreadSession } from "./threadSession";
import { noteTab } from "./tabs";
import { OLD_KEY, readThreads, writeStored } from "./threadStore";
import { NOT_SYNCED } from "./threadSync";

/** Two devices and a server: each device its own browser store, run in
 * turns, all the way to rest. */
let server: ReturnType<typeof conversationServer>;
class Memory {
  items = new Map<string, string>();
  limit = Infinity;
  /** What a storage event told the browser's tabs: a value stored again as
   * it was tells them nothing. */
  events: [string, string][] = [];
  get length() { return this.items.size; }
  key(i: number) { return [...this.items.keys()][i] ?? null; }
  getItem(k: string) { return this.items.get(k) ?? null; }
  setItem(k: string, v: string) {
    const rest = [...this.items].reduce((n, [key, x]) => key === k ? n : n + x.length, 0);
    if (rest + v.length > this.limit) throw new DOMException("full", "QuotaExceededError");
    if (this.items.get(k) !== v) this.events.push([k, v]);
    this.items.set(k, String(v));
  }
  removeItem(k: string) { this.items.delete(k); }
  clear() { this.items.clear(); }
  text() { return [...this.items.values()].join("\n"); }
}
class Device {
  store = new Memory();
  /** The tab's own, which outlives a reload. */
  tab = new Memory();
  session!: ThreadSession;
  /** How many of the store's events came before this page did. */
  heard = 0;
  form: GenerateForm;
  constructor(form: GenerateForm = DEFAULT_FORM) { this.form = form; }
  use() { vi.stubGlobal("localStorage", this.store); vi.stubGlobal("sessionStorage", this.tab); }
  /** Opens the page, as a load or a reload does. */
  async load() {
    this.use();
    this.heard = this.store.events.length;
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
const listed = (d: Device, name: string) => d.threads.find(t => threadLabel(t) === name)!;
const seen = () => server.bodies.join("\n") + JSON.stringify([...server.rows].map(([k, r]) => [k, r.name, [...r.parts]]));

beforeEach(() => {
  vi.useFakeTimers();
  server = conversationServer();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server.handle(url, init) ?? new Response("[]")));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Another tab of `a`'s browser, opened now. */
async function tabOf(a: Device) {
  const tab = new Device();
  tab.store = a.store;
  return tab.load();
}
/** The page goes: closed, or about to be loaded again. */
const close = (d: Device) => { d.use(); d.session.stop(); noteTab(d.store as unknown as Storage, d.session.tab, true); };

/** `d`, a tab, is told by the browser what others stored. */
async function hears(d: Device) {
  d.use();
  d.session.start();
  for (const [key, newValue] of d.store.events.slice(d.heard)) window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  d.session.stop();
  d.heard = d.store.events.length;
  await d.rest();
}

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

  it("keeps a name given offline to one only listed, through a reload too, until it is saved", async () => {
    const { a } = await pair();
    const c = await new Device().load();
    server.state.down = true;
    await c.update({ name: "Port" }, listed(c, "a harbour").id);
    server.state.down = false;
    await c.load();
    expect(c.threads.map(t => t.name)).toContain("Port");
    expect(c.threads.map(t => t.name)).not.toContain("a harbour");
    await c.sync(); await a.sync();
    expect(a.thread.name).toBe("Port");
    // Saved: a name given elsewhere since stands.
    await a.update({ name: "Quay" });
    await c.load();
    expect(c.threads.map(t => t.name)).toContain("Quay");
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

  it("is nobody else's when a conversation has none: neither shown in it nor saved to it", async () => {
    const a = await new Device().load(), b = await new Device().load();
    // Begun privately: its recipe never left the device.
    await a.update({ draftMemory: { private: true } });
    a.use(); a.session.setForm(form("hushhush"));
    await a.say("hushhush", { private: true, recipe: true, changes: [{ field: "Prompt", before: "", after: "hushhush" }] });
    b.use(); b.session.setForm(form("quite another"));
    await b.sync();
    await b.open("Private conversation");
    expect(b.thread.draft.prompt).toBe("");
    await b.sync();
    const key = b.thread.key!;
    expect(server.rows.get(key)!.parts.has("desk")).toBe(false);
    // Made here, it is this conversation's.
    b.use(); b.session.setForm(form("harbour"));
    await b.rest();
    expect(JSON.stringify(server.rows.get(key)!.parts.get("desk"))).toContain("harbour");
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
    const feel = (text: string, turn: number) => (t: Thread) => ({ branches: [{ ...branchesOf(t)[0], brief: foldUpdate(branchesOf(t)[0].brief, { feel: { text } }, turn, () => "x") }] });
    await b.update(t => feel("calm", t.turns[0].id!)(t));
    await a.sync();
    await a.say(SECRET, { private: true });
    await a.update(t => feel(SECRET, t.turns[1].id!)(t));
    await b.sync();
    expect(seen()).not.toContain(SECRET);
    expect(b.thread.branches?.[0].brief.feel?.text).toBe("calm");
    expect(a.thread.branches?.[0].brief.feel?.text).toBe(SECRET);
  });

  it("leaves others the feel and verdict it replaced, on a first upload too", async () => {
    const a = new Device(), b = await new Device().load();
    server.state.down = true;
    await a.load();
    const note = (turn: number, text: string) => (t: Thread) => ({ branches: [{ ...branchesOf(t)[0],
      brief: foldUpdate(branchesOf(t)[0].brief, { feel: { text }, verdict: { verdict: text === "calm" ? "works" : "off", why: text } }, t.turns[turn].id!, () => "x") }] });
    await a.say("open");
    await a.update(note(0, "calm"));
    await a.say(SECRET, { private: true });
    await a.update(note(1, SECRET));
    server.state.down = false;
    await a.sync(); await b.sync();
    await b.open("open");
    expect(seen()).not.toContain(SECRET);
    expect(b.thread.branches?.[0].brief).toMatchObject({ feel: { text: "calm" }, verdicts: [{ verdict: "works" }] });
    expect(a.thread.branches?.[0].brief).toMatchObject({ feel: { text: SECRET }, verdicts: [{ verdict: "off" }] });
    // What b adds reaches a, and neither goes on sending.
    await b.say("later"); await b.update(note(2, "misty"));
    await a.sync(); await b.sync(); await a.sync();
    expect(a.thread.branches?.[0].brief.feel?.text).toBe("misty");
    const n = server.bodies.length;
    await a.sync(); await b.sync();
    expect(server.bodies.length).toBe(n);
    // Taken back there, a's private one stands again on a alone.
    await b.update(t => ({ turns: t.turns.slice(0, -1) }));
    await a.sync();
    expect(a.thread.branches?.[0].brief.feel?.text).toBe(SECRET);
    expect(b.thread.branches?.[0].brief.feel?.text).toBe("calm");
    expect(seen()).not.toContain(SECRET);
  });

  it("leaves others the verdict the user gave before one given privately", async () => {
    const { a, b } = await pair();
    const judge = (v: "works" | "off", quiet: boolean) => (t: Thread) => ({ branches: [{ ...branchesOf(t)[0], brief: setVerdict(branchesOf(t)[0].brief, "x", v, undefined, quiet ? SECRET : undefined, undefined, quiet) }] });
    server.state.down = true;
    await a.update(judge("works", false));
    await a.update(judge("off", true));
    server.state.down = false;
    await a.sync(); await b.sync();
    expect(b.thread.branches?.[0].brief.verdicts).toMatchObject([{ verdict: "works" }]);
    // Given again in the open, its words are still the private one's.
    await a.update(judge("off", false));
    expect(a.thread.branches?.[0].brief.verdicts).toMatchObject([{ verdict: "off", private: true }]);
    expect(seen()).not.toContain(SECRET);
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

describe("what both devices said of one thing", () => {
  it("keeps both feels, and taking either back leaves the other, on both", async () => {
    for (const taken of ["one", "two"]) {
      server = conversationServer();
      const { a, b } = await pair();
      const feel = (text: string) => (t: Thread) => ({ branches: [{ ...branchesOf(t)[0],
        brief: foldUpdate(branchesOf(t)[0].brief, { feel: { text }, verdict: { verdict: "works", why: text } }, t.turns[t.turns.length - 1].id!, () => "x") }] });
      await a.update(feel("first"));
      await b.sync();
      server.state.down = true;
      await a.say("one"); await a.update(feel("one"));
      await b.say("two"); await b.update(feel("two"));
      server.state.down = false;
      await a.sync(); await b.sync(); await a.sync();
      expect(a.thread.branches?.[0].brief.feel?.text).toBe(b.thread.branches?.[0].brief.feel?.text);
      expect(a.thread.branches?.[0].brief.verdicts).toEqual(b.thread.branches?.[0].brief.verdicts);
      await a.update(t => ({ turns: t.turns.filter(x => x.message !== taken) }));
      await b.sync(); await a.sync();
      for (const d of [a, b]) {
        const left = taken === "one" ? "two" : "one";
        expect(d.thread.branches?.[0].brief).toMatchObject({ feel: { text: left }, verdicts: [{ note: left }] });
        await d.update(t => ({ turns: t.turns.filter(x => x.message !== left) }));
      }
      await a.sync(); await b.sync();
      for (const d of [a, b]) expect(d.thread.branches?.[0].brief).toMatchObject({ feel: { text: "first" }, verdicts: [{ note: "first" }] });
    }
  });
});

describe("two tabs of a browser", () => {
  const SECRET = "hushhush";
  const form = (prompt: string) => ({ ...DEFAULT_FORM, prompt });

  it("take a private recipe from each other as private, sent by neither", async () => {
    const { a } = await pair();
    const tab = await tabOf(a);
    // Under other hands in the tab: another conversation is shown.
    tab.use(); tab.session.switchTo(newThread(60, DEFAULT_FORM));
    await tab.rest();
    await a.update({ draftMemory: { private: true } });
    a.use(); a.session.setForm(form(SECRET));
    await a.rest();
    await hears(tab);
    await tab.open("a harbour");
    expect(tab.thread.draft.prompt).toBe(SECRET);
    await tab.say("from the tab");
    // A third, opened now, finds it in the store.
    const third = await tabOf(a);
    await third.say("from a third");
    expect(seen()).not.toContain(SECRET);
  });

  it("take one offered, by Use it, as private", async () => {
    const { a } = await pair();
    const tab = await tabOf(a);
    await a.update({ draftMemory: { private: true } });
    a.use(); a.session.setForm(form(SECRET));
    await a.rest();
    await hears(tab);
    expect(tab.thread.elsewhere?.draft.prompt).toBe(SECRET);
    // The offer outlives a reload.
    close(tab); await tab.load();
    tab.use(); tab.session.setForm(tab.session.takeElsewhere().draft);
    await tab.rest();
    await tab.say("from the tab");
    expect(tab.thread.draft.prompt).toBe(SECRET);
    expect(seen()).not.toContain(SECRET);
  });

  it("each find their own unsent message again", async () => {
    const { a } = await pair();
    const tab = await tabOf(a);
    await a.update({ text: "half a thought" });
    await tab.update({ text: "another", sending: { message: "on its way" } });
    await a.update({ locks: ["Prompt"] });
    close(a); await a.load();
    close(tab); await tab.load();
    expect(a.thread).toMatchObject({ text: "half a thought" });
    expect(a.thread.sending).toBeUndefined();
    expect(tab.thread).toMatchObject({ text: "another", sending: { message: "on its way" } });
  });

  it("give a closed tab's message to the next one opened, once, and never an open one's", async () => {
    const { a } = await pair();
    const tab = await tabOf(a);
    await a.update({ text: "still typing" });
    await tab.update({ text: "left behind", draftMemory: { private: true } });
    expect((await tabOf(a)).thread.text).toBe("");
    close(tab);
    const next = await tabOf(a);
    expect(next.thread).toMatchObject({ text: "left behind", draftMemory: { private: true } });
    await next.update({ text: "", draftMemory: undefined });
    close(next);
    expect((await tabOf(a)).thread.text).toBe("");
    close(a); await a.load();
    expect(a.thread.text).toBe("still typing");
  });

  it("keep theirs however long they stay open, polling or only written in, until silent a day", async () => {
    const { a } = await pair();
    await a.update({ text: "half a thought", sending: { message: "on its way" } });
    for (let h = 0; h < 50; h += 5) { vi.setSystemTime(Date.now() + 5 * 3_600_000); await a.sync(); }
    expect((await tabOf(a)).thread).toMatchObject({ text: "" });
    for (let h = 0; h < 50; h += 5) { vi.setSystemTime(Date.now() + 5 * 3_600_000); await a.update({ text: `half a thought ${h}` }); }
    const other = await tabOf(a);
    expect(other.thread.text).toBe("");
    expect(other.thread.sending).toBeUndefined();
    await a.load();
    expect(a.thread).toMatchObject({ text: "half a thought 45", sending: { message: "on its way" } });
    // Crashed: it never said that it went.
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect((await tabOf(a)).thread.text).toBe("half a thought 45");
  });

  it("are known to be open while hidden, with nothing polled or written", async () => {
    vi.resetModules();
    const d = new Device();
    d.use();
    const { ThreadSession: Fresh } = await import("./threadSession");
    const session = new Fresh(DEFAULT_FORM);
    session.start();
    session.stop();
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    const { at } = JSON.parse(d.store.getItem(`moire.generate.conversationTab/${session.tab}`)!) as { at: number };
    expect(Date.now() - at).toBeLessThan(2 * 3_600_000);
  });

  it("hear of a private recipe that was only stored once room was made", async () => {
    const { a } = await pair();
    a.use();
    const t = { ...newThread(9, form("a harbour")), key: "k".repeat(16) }, store = a.store as unknown as Storage;
    const written = new Map<string, string>();
    writeStored(store, t, NOT_SYNCED, written, "tab");
    const head = () => a.store.events.filter(([k]) => k.endsWith(t.key)).length;
    const before = head();
    const next = { ...t, draft: form(SECRET), privateRecipe: true };
    // Full just after the recipe, before the header.
    const set = a.store.setItem.bind(a.store);
    a.store.setItem = (k, v) => { if (k.endsWith(t.key)) throw new DOMException("full", "QuotaExceededError"); set(k, v); };
    expect(writeStored(store, next, NOT_SYNCED, written, "tab")).toBe("full");
    a.store.setItem = set;
    expect(writeStored(store, next, NOT_SYNCED, written, "tab")).toBeUndefined();
    expect(head()).toBe(before + 1);
  });

  it("let go of what nobody came back for", async () => {
    const { a } = await pair();
    const tab = await tabOf(a);
    await tab.update({ text: "long ago" });
    close(tab);
    vi.setSystemTime(Date.now() + 60 * 86_400_000);
    expect((await tabOf(a)).thread.text).toBe("");
    expect(a.store.text()).not.toContain("long ago");
  });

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

it.each(["replaced by a retry", "taken back"])("holds a private recipe back once the turn that said so is %s", async how => {
  const a = await new Device().load();
  await a.say("a harbour");
  await a.update({ draftMemory: { private: true } });
  a.use(); a.session.setForm({ ...DEFAULT_FORM, prompt: "hushhush" });
  await a.rest();
  await a.update({ draftMemory: undefined });
  await a.say("brighter");
  expect(a.thread.turns[1].kept).toBe("recipe");
  const again = { message: "from the recipe", reply: "Sure." };
  if (how === "taken back") { await a.update(t => ({ turns: t.turns.slice(0, 1) })); await a.say(again.message); }
  else await a.update(t => ({ turns: [t.turns[0], again] }));
  await a.say("and after");
  expect(seen()).toContain("a harbour");
  for (const words of ["hushhush", "from the recipe", "and after"]) expect(seen()).not.toContain(words);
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

  it("keeps a private judgment, though every turn is saved", async () => {
    const a = await new Device().load();
    const long = "word ".repeat(400);
    const judged = { id: "event-one", first: "x", second: "y", branch: 0, effect: "better", at: 5, private: true, stored: false } as unknown as NonNullable<Thread["comparisons"]>[number];
    for (const name of ["one", "two", "three"]) {
      await a.say(name, { reply: long });
      if (name === "one") await a.update(t => ({ branches: [{ ...branchesOf(t)[0], brief: setVerdict(branchesOf(t)[0].brief, "x", "off", undefined, "quietly", undefined, true) }] }));
      if (name === "two") await a.update({ comparisons: [judged] });
      a.use(); a.session.switchTo(newThread(Date.now(), DEFAULT_FORM));
      await a.rest();
    }
    a.store.limit = a.store.text().length + 1500;
    await a.say("four", { reply: long });
    expect(a.threads.filter(t => t.stub).map(t => t.name)).toEqual(["three"]);
    a.store.limit = Infinity;
    // Nor does a delete elsewhere take it.
    server.rows.forEach(r => { r.deleted = true; });
    await a.sync(); await a.sync();
    expect(a.threads.find(t => t.name === "one")).toMatchObject({ gone: "kept" });
    expect(a.threads.find(t => t.name === "two")).toMatchObject({ gone: "kept", comparisons: [{ id: "event-one" }] });
  });

  it("never lets go of what another tab is still writing in", async () => {
    const a = await new Device().load();
    const long = "word ".repeat(400);
    for (const name of ["one", "two"]) {
      await a.say(name, { reply: long });
      a.use(); a.session.switchTo(newThread(Date.now(), DEFAULT_FORM));
      await a.rest();
    }
    const tab = await tabOf(a);
    await tab.open("one");
    await tab.update({ text: "half a thought" });
    a.store.limit = a.store.text().length + 1500;
    await a.say("four", { reply: long });
    expect(a.store.text()).toContain("half a thought");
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
  const add = async (device: Device, picture: string) => { await keepPicture(device.thread.key!, picture, btoa("webp")); return { attachments: [{ picture }] }; };

  it("follow the turn that names them to the server, and go with it", async () => {
    const { a, b } = await pair();
    const id = image();
    await a.say("like this", await add(a, id));
    expect([...server.pictures]).toEqual([`${a.thread.key}/${id}`]);
    await b.sync();
    expect(b.thread.turns[1].attachments).toEqual([{ picture: id }]);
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
    await a.update({ staged: (await add(a, typed)).attachments });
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
    expect(a.thread.turns.map(t => t.attachments)).toEqual([undefined, [{ picture: first }], [{ picture: then }]]);
    expect(a.thread.staged).toEqual([{ picture: typed }]);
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

it("opens each of two tabs' conversations on its own recipe, whichever stored last", async () => {
  const recipe = (prompt: string): GenerateForm => ({ ...DEFAULT_FORM, prompt });
  const edits = (d: Device, prompt: string) => {
    d.use();
    d.form = recipe(prompt);
    d.session.setForm(d.form);
    d.session.holdDraft(d.form, false);
  };
  const reload = async (d: Device) => {
    d.use();
    d.session.leaveDraft(d.form, false);
    close(d);
    d.form = loadDraft();
    return d.load();
  };
  const a = await new Device().load();
  edits(a, "harbour");
  await a.say("a harbour");
  const b = await tabOf(a);
  b.use();
  b.session.switchTo(newThread(99, DEFAULT_FORM));
  edits(b, "forest");
  await b.say("a forest");
  // An answer arriving in the first tab doesn't take the draft over.
  await a.update({ name: "a harbour" });
  expect(loadDraft().prompt).toBe("forest");

  await reload(a);
  expect([threadLabel(a.thread), a.form.prompt]).toEqual(["a harbour", "harbour"]);
  await reload(b);
  expect([threadLabel(b.thread), b.form.prompt]).toEqual(["a forest", "forest"]);
  expect(Object.fromEntries(kept(a).map(t => [threadLabel(t), t.draft.prompt]))).toEqual({ "a harbour": "harbour", "a forest": "forest" });
});
