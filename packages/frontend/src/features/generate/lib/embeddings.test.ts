import { describe, expect, it } from "vitest";
import { DEFAULT_BLOCKS, DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { embeddingsOf, moveEmbedding, weighEmbedding, withEmbedding, withoutEmbedding } from "./embeddings";

const form = (p: Partial<GenerateForm>): GenerateForm => ({ ...DEFAULT_FORM, ...p });
const brief = (f: GenerateForm) => embeddingsOf(f, []).map((e) => `${e.side} ${e.name} ${e.weight} ${e.at.in}`);

describe("embeddings of a draft", () => {
  it("reads them from the text of both prompts, a preset and an old layer", () => {
    expect(brief(form({
      prompt: "1girl, embedding:Smooth_Quality, smile",
      negative: "bad quality,worst quality, (embedding:lazyneg:1.2),",
      negativePreset: { id: "gone", text: "embedding:easynegative" },
      blocks: [...DEFAULT_BLOCKS, { kind: "embedding", id: "x", name: "old" }],
    }))).toEqual([
      "positive Smooth_Quality 1 text", "positive old 1 layer", "negative easynegative 1 preset", "negative lazyneg 1.2 text",
    ]);
  });

  it("adds one to a prompt's text, once a side", () => {
    const f = withEmbedding(form({ negative: "blurry, " }), "lazyneg", "negative");
    expect(f.negative).toBe("blurry, embedding:lazyneg");
    expect(withEmbedding(f, "lazyneg", "negative")).toBe(f);
    expect(withEmbedding(f, "lazyneg", "positive").prompt).toBe("embedding:lazyneg");
  });

  it("removes, weighs and moves one, leaving the rest as written", () => {
    const f = form({ prompt: "1girl", negative: "blurry,embedding:lazyneg, rain" });
    const [e] = embeddingsOf(f, []);
    expect(withoutEmbedding(f, e).negative).toBe("blurry,rain");
    const heavy = weighEmbedding(f, e, 1.2);
    expect(heavy.negative).toBe("blurry,(embedding:lazyneg:1.2), rain");
    const moved = moveEmbedding(heavy, embeddingsOf(heavy, [])[0]);
    expect([moved.prompt, moved.negative]).toEqual(["1girl, (embedding:lazyneg:1.2)", "blurry,rain"]);
    expect(weighEmbedding(heavy, embeddingsOf(heavy, [])[0], 1).negative).toBe(f.negative);
  });

  it("keeps the weight of one moved out of a weighted group", () => {
    const f = form({ prompt: "1girl", negative: "(bad, embedding:lazyneg:1.2)" });
    const moved = moveEmbedding(f, embeddingsOf(f, [])[0]);
    expect([moved.prompt, moved.negative]).toEqual(["1girl, (embedding:lazyneg:1.2)", "(bad:1.2)"]);
  });

  it("moves an old layer into the text", () => {
    const f = form({ blocks: [...DEFAULT_BLOCKS, { kind: "embedding", id: "x", name: "old" }] });
    const moved = moveEmbedding(f, embeddingsOf(f, [])[0]);
    expect([moved.negative, moved.blocks]).toEqual(["embedding:old", DEFAULT_BLOCKS]);
  });
});
