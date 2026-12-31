import { describe, expect, it } from "vitest";
import { cleanPrompt, cleanupWords } from "./promptCleanup";

describe("cleanPrompt", () => {
  it("keeps a repeated plain tag at its first place, spaces and underscores alike", () => {
    const c = cleanPrompt("1girl, red hair, smile, red_hair, 1girl");
    expect(c.text).toBe("1girl, red hair, smile");
    expect(c.repeats).toBe(2);
  });

  it("counts weighted and grouped copies, keeping the first place", () => {
    const remixed = "(xxx667_illu, masterpiece,best quality, source_anime,:1.1), model_style, 1girl, masterpiece, best_quality";
    const c = cleanPrompt(remixed);
    expect(c.text).toBe("(xxx667_illu, masterpiece,best quality, source_anime,:1.1), model_style, 1girl");
    expect(c.repeats).toBe(2);
  });

  it("gives the kept copy the heaviest copy's weight", () => {
    expect(cleanPrompt("smile, (smile:1.3), 1girl").text).toBe("(smile:1.3), 1girl");
    expect(cleanPrompt("(smile:1.3), smile, (smile:0.8)").text).toBe("(smile:1.3)");
    expect(cleanPrompt("1girl, (smile, 1girl:1.1)").text).toBe("(1girl:1.1), (smile:1.1)");
    // Several at once, the offsets still right.
    expect(cleanPrompt("cat, dog, (dog:1.2), (cat:1.4)").text).toBe("(cat:1.4), (dog:1.2)");
    // A first place in a group shares its weight: the heaviest copy stays.
    expect(cleanPrompt("(smile, sky:1.1), (smile:1.3)").text).toBe("(sky:1.1), (smile:1.3)");
  });

  it("lists what changes, as written: the weights taken, then the copies gone", () => {
    expect(cleanPrompt("1girl, smile, red hair, (smile:1.3), red_hair,").changes).toEqual([
      { from: "smile", to: "(smile:1.3)" }, { from: "(smile:1.3)" }, { from: "red_hair" },
    ]);
    expect(cleanPrompt("1girl, smile").changes).toEqual([]);
  });

  it("counts an alias beside its tag as a repeat, keeping the tag's spelling", () => {
    const places = { eyes_closed: { alias_of: "closed_eyes" }, eye_closed: { alias_of: "closed_eyes" } };
    const c = cleanPrompt("eyes_closed, solo, closed_eyes", places);
    expect(c).toMatchObject({ text: "solo, closed_eyes", repeats: 1, changes: [{ from: "eyes_closed", why: "same as closed_eyes" }] });
    expect(cleanPrompt("closed eyes, (eyes_closed:1.2)", places).text).toBe("(closed eyes:1.2)");
    expect(cleanPrompt("eye_closed, solo, eyes_closed", places).text).toBe("eye_closed, solo");
    // The alias is the heavier copy: it stays, under the tag's name.
    expect(cleanPrompt("(smile, closed eyes:0.9), eyes closed", places).text).toBe("(smile:0.9), closed eyes");
    expect(cleanPrompt("eyes_closed, solo, closed_eyes").repeats).toBe(0);
  });

  it("takes out what another layer sends, saying which", () => {
    const sent = new Map([["trigger_word", ["LoRAs"]], ["closed_eyes", ["Eula", "Prefix"]]]);
    const c = cleanPrompt("(trigger_word, best quality:1.1), 1girl, eyes_closed", { eyes_closed: { alias_of: "closed_eyes" } }, sent);
    expect(c).toMatchObject({ text: "(best quality:1.1), 1girl", repeats: 2 });
    expect(c.changes).toEqual([{ from: "trigger_word", why: "also in LoRAs" }, { from: "eyes_closed", why: "also in Eula, Prefix" }]);
    // Its own repeats and commas still go; a part of its own keeps its tags.
    expect(cleanPrompt("trigger_word,, smile, smile", undefined, sent)).toMatchObject({ text: "smile", repeats: 2 });
    expect(cleanPrompt("trigger_word, 1girl BREAK sky", undefined, sent).changes).toEqual([]);
  });

  it("leaves grouped repeats in an AND prompt and prompt edits alone", () => {
    const text = "smile, (eula, smile) AND (furina, smile)";
    expect(cleanPrompt(text).text).toBe(text);
    expect(cleanPrompt("sketch, [masterpiece:sketch:0.5]").text).toBe("sketch, [masterpiece:sketch:0.5]");
  });

  it("drops doubled, leading and trailing commas and spaces before one", () => {
    const c = cleanPrompt(", 1girl,, smile , ,garden,  ");
    expect(c.text).toBe("1girl, smile,garden");
    expect(c.commas).toBe(4);
  });

  it("keeps an escaped comma and the lines as written", () => {
    expect(cleanPrompt("a\\, b, c").text).toBe("a\\, b, c");
    expect(cleanPrompt("1girl, smile,\nsky, cloud\n\nBREAK\nsea").text).toBe("1girl, smile,\nsky, cloud\n\nBREAK\nsea");
  });

  it("leaves a repeat across BREAK or AND alone", () => {
    expect(cleanPrompt("eula, smile AND furina, smile").text).toBe("eula, smile AND furina, smile");
    expect(cleanPrompt("1girl, red hair BREAK 1girl, sky").text).toBe("1girl, red hair BREAK 1girl, sky");
    expect(cleanPrompt("1girl, smile BREAK sky, sky").text).toBe("1girl, smile BREAK sky");
  });

  it("keeps a line's leading comma when it is the only one between two lines", () => {
    expect(cleanPrompt("1girl, smile\n, garden").text).toBe("1girl, smile\n, garden");
    expect(cleanPrompt("1girl, smile,\n, garden").text).toBe("1girl, smile,\ngarden");
  });

  it("leaves trailing space alone with no comma there", () => {
    expect(cleanPrompt("1girl, smile  \n").text).toBe("1girl, smile  \n");
  });

  it("drops a line that was only commas", () => {
    expect(cleanPrompt("1girl,\n, ,\nsmile").text).toBe("1girl,\nsmile");
  });

  it("changes nothing on a tidy prompt", () => {
    expect(cleanPrompt("1girl, smile")).toEqual({ text: "1girl, smile", repeats: 0, commas: 0, changes: [] });
  });
});

describe("cleanupWords", () => {
  it("says what it would remove", () => {
    expect(cleanupWords({ text: "", repeats: 1, commas: 2 }, true)).toBe("Remove 1 repeated tag and 2 stray commas");
    expect(cleanupWords({ text: "", repeats: 0, commas: 0 }, true)).toBe("Tidy the commas");
    expect(cleanupWords({ text: "", repeats: 0, commas: 0 }, false)).toBeNull();
  });
});
