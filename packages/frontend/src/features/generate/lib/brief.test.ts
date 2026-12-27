import { BRIEF_ITEMS_MAX, BRIEF_VERDICTS_MAX } from "@/features/llm/lib/limits";
import { describe, expect, it } from "vitest";
import {
  activeBranch, addItem, briefPayload, buildFrom, clearVerdict, editBrief, emptyBrief, foldUpdate, prunedBriefs, readBranches, removeItem, setFeel, setVerdict, switchBranch, undoBrief, verdictMessage, verdictOn, type Brief,
} from "./brief";
import { DEFAULT_FORM } from "./generateForm";

const none = () => undefined;
const texts = (b: Brief, list: "keep" | "change" | "avoid" | "concerns") => b[list].map(i => i.text);

describe("folding the model's additions", () => {
  it("adds only what is new, never what the user took out", () => {
    let b = addItem(emptyBrief(), "keep", "film grain");
    b = addItem(b, "avoid", "glossy lighting");
    b = removeItem(b, "avoid", b.avoid[0].id);
    b = foldUpdate(b, {
      keep: [{ text: "Film  grain", said: "keep the grain" }, { text: "empty space", said: "the empty space" }],
      avoid: [{ text: "glossy lighting", said: "lose the glossy lighting" }],
    }, 7, none);
    expect(texts(b, "keep")).toEqual(["film grain", "empty space"]);
    expect(b.keep[1]).toMatchObject({ source: "chat", turn: 7, said: "the empty space" });
    expect(b.avoid).toEqual([]);
  });

  it("keeps the user's own feel and verdict over the model's", () => {
    let b = setVerdict(setFeel(emptyBrief(), "quiet and rainy"), "img-4", "works");
    b = foldUpdate(b, { feel: { text: "glossy and loud" }, verdict: { verdict: "off", image: "#4", said: "x" } }, 3, () => "img-4");
    expect(b.feel?.text).toBe("quiet and rainy");
    expect(b.verdicts).toMatchObject([{ image: "img-4", verdict: "works", source: "user" }]);
  });

  it("gives a reworded feel an id of its own, and the same words none", () => {
    const b = setFeel(emptyBrief(), "quiet");
    expect(setFeel(b, "quiet").feel?.id).toBe(b.feel!.id);
    expect(setFeel(b, "loud").feel!.id).toBeGreaterThan(b.feel!.id);
  });

  it("records a verdict on the image it names, its reason only when given", () => {
    const b = foldUpdate(emptyBrief(), { verdict: { verdict: "off", image: "#2", said: "something is off with #2" } }, 4,
      label => label === "#2" ? "img-2" : undefined);
    expect(b.verdicts).toEqual([{ id: expect.any(Number), image: "img-2", verdict: "off", source: "chat", turn: 4, said: "something is off with #2" }]);
    // An image the conversation doesn't have: no verdict.
    expect(foldUpdate(emptyBrief(), { verdict: { verdict: "off", image: "#9" } }, 4, none).verdicts).toEqual([]);
  });

  it("lets the latest message take back or reverse an earlier entry, the user's own too", () => {
    let b = addItem(addItem(emptyBrief(), "avoid", "paper lanterns"), "keep", "haze");
    b = addItem(b, "keep", "soft focus");
    b = foldUpdate(b, { change: [{ text: "a few dim paper lanterns", said: "add a few dim paper lanterns" }], drop: ["Haze"] }, 9, none);
    expect(texts(b, "avoid")).toEqual([]);
    expect(texts(b, "keep")).toEqual(["soft focus"]);
    expect(texts(b, "change")).toEqual(["a few dim paper lanterns"]);
    // Taking the message back brings back what it took back.
    const t = prunedBriefs({ turns: [{ id: 1 }], branches: [{ id: 0, created: 0, brief: b }] });
    const back = activeBranch(t).brief;
    expect(texts(back, "avoid")).toEqual(["paper lanterns"]);
    expect(texts(back, "keep")).toEqual(["soft focus", "haze"]);
    expect(texts(back, "change")).toEqual([]);
    expect(back.superseded).toEqual([]);
    // And it outlasts a reload.
    const saved = readBranches(JSON.parse(JSON.stringify([{ id: 0, created: 0, brief: b }])), f => f);
    expect(saved?.[0].brief.superseded).toHaveLength(2);
    // The same lean adds beside it.
    b = foldUpdate(b, { keep: [{ text: "soft focus edges" }] }, 10, none);
    expect(texts(b, "keep")).toEqual(["soft focus", "soft focus edges"]);
  });

  it("holds a list to its limit, the model's oldest going first", () => {
    let b = addItem(emptyBrief(), "keep", "mine");
    b = foldUpdate(b, { keep: Array.from({ length: BRIEF_ITEMS_MAX + 2 }, (_, i) => ({ text: "item " + i })) }, 1, none);
    expect(b.keep).toHaveLength(BRIEF_ITEMS_MAX);
    expect(texts(b, "keep")[0]).toBe("mine");
  });
});

describe("verdicts on a batch larger than a request carries", () => {
  const judge = (b: Brief, run: number, n: number) =>
    Array.from({ length: n }, (_, i) => i).reduce((x, i) => setVerdict(x, `r${run}-${i}`, "works", undefined, undefined, run), b);
  const label = (id: string) => "#" + id;

  it("keeps every one on the batch, through a reload, and sends the latest", () => {
    const b = judge(judge(emptyBrief(), 1, 12), 2, 12);
    const on = (x: Brief, run: number) => x.verdicts.filter(v => v.run === run).length;
    expect([on(b, 1), on(b, 2)]).toEqual([BRIEF_VERDICTS_MAX, 12]);
    expect(verdictOn(b, "r2-0")?.verdict).toBe("works");
    const [read] = readBranches(JSON.parse(JSON.stringify([{ id: 0, created: 0, brief: b }])), f => f)!;
    expect(read.brief.verdicts).toEqual(b.verdicts);
    const sent = briefPayload(b, undefined, label)!.verdicts;
    expect(sent.map(v => v.image)).toEqual(Array.from({ length: BRIEF_VERDICTS_MAX }, (_, i) => `#r2-${i + 4}`));
  });

  it("counts one the model read from a message in its batch", () => {
    const b = foldUpdate(judge(emptyBrief(), 2, 11), { verdict: { verdict: "off", image: "#12", said: "#12 is off" } }, 4, () => "r2-11", () => 2);
    const more = Array.from({ length: 9 }, (_, i) => `old${i}`).reduce((x, id) => setVerdict(x, id, "off"), b);
    expect(more.verdicts.filter(v => v.run === 2)).toHaveLength(12);
    expect(more.verdicts).toHaveLength(12 + BRIEF_VERDICTS_MAX);
  });

  it("says them all in one message within what a request takes", () => {
    const rated = (n: number, note?: string) => Array.from({ length: n }, (_, i) => ({ number: i + 1, verdict: i % 2 ? "off" as const : "works" as const, ...(note ? { note } : {}) }));
    const long = verdictMessage(rated(12, "too bright ".repeat(27)), 12, 1);
    expect(long.length).toBeLessThanOrEqual(1000);
    expect(long).toContain("12 of the 12 new images: #1 works (\"too bright");
    expect(long).toContain("#12 is off (\"too");
    const many = verdictMessage(rated(100), 100, 1);
    expect(many.length).toBeLessThanOrEqual(1000);
    expect(many).toContain("#1, #3, #5");
    expect(many).toContain("#100 are off");
    expect(verdictMessage(rated(64).map(v => ({ ...v, verdict: "works" as const })), 64, 1)).toMatch(/images: #1 works; |images: #1 to #64 work\./);
    expect(verdictMessage(rated(900), 900, 1).length).toBeLessThanOrEqual(1000);
    // A few short ones whole, as before.
    expect(verdictMessage([{ number: 3, verdict: "off", facet: "light", note: "too flat" }], 1, 3)).toContain('the new image: #3 is off (light: "too flat"). Answer that verdict briefly');
  });
});

describe("undo", () => {
  const thread = (turns: number[], brief: Brief) => ({ turns: turns.map(id => ({ id })), branches: [{ id: 0, created: 0, brief }] });

  it("drops what a turn added once the turn is gone, keeping the user's", () => {
    let b = addItem(emptyBrief(), "keep", "mine");
    b = foldUpdate(b, { keep: [{ text: "theirs" }], feel: { text: "lonely" } }, 5, none);
    const t = prunedBriefs(thread([1, 2], b));
    expect(texts(activeBranch(t).brief, "keep")).toEqual(["mine"]);
    expect(activeBranch(t).brief.feel).toBeUndefined();
    const kept = thread([1, 5], b);
    expect(prunedBriefs(kept)).toBe(kept);
  });

  it("restores the last surviving chat feel and verdict after reload and a middle turn is removed", () => {
    let brief = emptyBrief();
    for (const [i, verdict] of (["works", "mixed", "off"] as const).entries()) {
      brief = foldUpdate(brief, { feel: { text: verdict }, verdict: { verdict } }, i + 1, () => "image");
    }
    const saved = readBranches(JSON.parse(JSON.stringify(thread([1, 2, 3], brief).branches)), f => f)![0].brief;
    const middle = activeBranch(prunedBriefs(thread([1, 3], saved))).brief;
    expect(middle.feel?.text).toBe("off");
    const restored = activeBranch(prunedBriefs(thread([1], middle))).brief;
    expect(restored.feel?.text).toBe("works");
    expect(verdictOn(restored, "image")?.verdict).toBe("works");
    const user = clearVerdict(setFeel(middle, "my direction"), "image");
    const left = activeBranch(prunedBriefs(thread([1], user))).brief;
    expect(left.feel?.text).toBe("my direction");
    expect(left.verdicts).toEqual([]);
  });

  it("undoes the user's last edit, once", () => {
    const t = { turns: [], branches: [{ id: 0, created: 0, brief: addItem(emptyBrief(), "keep", "grain") }] };
    const reset = { ...t, ...editBrief(t, () => emptyBrief()) };
    expect(activeBranch(reset).brief.keep).toEqual([]);
    const back = { ...reset, ...undoBrief(reset) };
    expect(texts(activeBranch(back).brief, "keep")).toEqual(["grain"]);
    expect(activeBranch(back).undo).toBeUndefined();
  });
});

describe("branches", () => {
  const draft = (prompt: string) => ({ ...DEFAULT_FORM, prompt });

  it("builds from an image on a branch of its own, the brief carried over and kept apart", () => {
    const t0 = { turns: [], ...editBrief({ turns: [] }, b => addItem(b, "keep", "grain")) };
    const built = buildFrom(t0, "img-2", draft("before"), 10);
    expect(built.created).toBe(true);
    let t = { ...t0, ...built };
    expect(activeBranch(t)).toMatchObject({ id: built.branch, baseline: "img-2", parent: 0 });
    expect(texts(activeBranch(t).brief, "keep")).toEqual(["grain"]);
    t = { ...t, ...editBrief(t, b => addItem(b, "change", "warmer light")) };
    // Back on the start: its draft back, and none of the branch's brief.
    t = { ...t, ...switchBranch(t, 0, draft("on the branch")) };
    expect(activeBranch(t).draft?.prompt).toBe("before");
    expect(activeBranch(t).brief.change).toEqual([]);
    expect(t.branches.find(b => b.id === built.branch)?.draft?.prompt).toBe("on the branch");
    // The same image again: its branch, not a second one.
    expect(buildFrom(t, "img-2", draft("x"))).toMatchObject({ created: false, branch: built.branch });
  });

  it("reads back what it can, dropping only what is malformed", () => {
    const restore = (f: typeof DEFAULT_FORM) => f;
    expect(readBranches(undefined, restore)).toBeUndefined();
    expect(readBranches("nope", restore)).toBeUndefined();
    const read = readBranches([
      { id: 0, created: 1, brief: { keep: [{ id: 1, text: "grain", source: "user" }, { id: 2, text: 3 }], verdicts: "x" } },
      { id: 0, brief: {} },
      { nope: true },
      { id: 2, baseline: "img", brief: null, draft: draft("p") },
    ], restore)!;
    expect(read.map(b => b.id)).toEqual([0, 2]);
    expect(texts(read[0].brief, "keep")).toEqual(["grain"]);
    expect(read[0].brief.verdicts).toEqual([]);
    expect(read[1]).toMatchObject({ baseline: "img", brief: emptyBrief() });
  });
});

describe("as a request sends it", () => {
  it("includes image IDs for the visibility recheck and sends nothing for an empty brief", () => {
    expect(briefPayload(emptyBrief(), undefined, none)).toBeUndefined();
    let b = setVerdict(emptyBrief(), "lib:out/4.png", "off");
    b = setVerdict(b, "lib:gone.png", "works", "light");
    b = addItem(b, "keep", "grain", "old photo feel");
    const label = (id: string) => id === "lib:out/4.png" ? "#4" : id === "lib:out/2.png" ? "#2" : undefined;
    expect(briefPayload(b, "lib:out/2.png", label)).toEqual({
      keep: [{ text: "grain", why: "old photo feel" }], change: [], avoid: [], concerns: [],
      verdicts: [{ image: "#4", image_id: "lib:out/4.png", verdict: "off" }, { image: "an earlier image", image_id: "lib:gone.png", verdict: "works", facet: "light" }],
      baseline: "#2",
    });
  });

  it("sends the user's words with what the model read from them, so a cut history keeps them", () => {
    let b = foldUpdate(emptyBrief(), {
      verdict: { verdict: "off", image: "#3", said: "#3 is off, the pose is stiff" },
      keep: [{ text: "haze", said: "keep the haze, it feels calm" }, { text: "soft focus", said: "keep the soft focus", why: "it feels calm" }],
    }, 2, label => label === "#3" ? "img-3" : undefined);
    b = setVerdict(b, "img-5", "off", undefined, "too bright");
    const label = (id: string) => id === "img-3" ? "#3" : id === "img-5" ? "#5" : undefined;
    expect(briefPayload(b, undefined, label)).toMatchObject({
      keep: [{ text: "haze", said: "keep the haze, it feels calm" }, { text: "soft focus", why: "it feels calm" }],
      verdicts: [{ image: "#3", verdict: "off", said: "#3 is off, the pose is stiff" }, { image: "#5", verdict: "off", note: "too bright" }],
    });
    expect(briefPayload(b, undefined, label)?.keep[1]).not.toHaveProperty("said");
  });
});

it("omits private verdicts and verdicts on privately made images, and nothing else they came with", () => {
  let b = foldUpdate(emptyBrief(), { verdict: { verdict: "off", why: "private chat reason" } }, 1, () => "one");
  b = foldUpdate(b, { verdict: { verdict: "works" }, keep: [{ text: "the umbrella" }] }, 2, () => "two");
  b = setVerdict(b, "three", "off", "light", "private click", undefined, true);
  b = setVerdict(b, "four", "mixed");
  const saved = readBranches([{ id: 0, brief: b }], f => f)![0].brief;
  const payload = briefPayload(saved, undefined, none, {
    isPrivate: image => image === "one" || image === "two",
  });
  expect(payload?.verdicts).toEqual([{ image: "an earlier image", image_id: "four", verdict: "mixed" }]);
  expect(payload?.keep).toEqual([{ text: "the umbrella" }]);
});
