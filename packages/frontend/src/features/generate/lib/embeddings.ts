/**
 * The embeddings a draft sends. The prompts' text is the source: one written
 * there (`embedding:name`) is one here, and adding, removing, weighing or
 * moving one is an edit to that text. Pure.
 */
import { formatWeight } from "@/features/tags/lib/tags";
import { embeddingWord } from "./compose";
import type { Preset } from "./generate";
import { presetText, removeBlock, type GenerateForm } from "./generateForm";
import { appendPiece, promptTerms, removeTerms } from "./prompt/promptOutline";
import { bumpWeight } from "./prompt/promptEdit";

export type Side = "positive" | "negative";

export type EmbeddingUse = {
  name: string;
  side: Side;
  weight: number;
  /** Where it is written: a prompt's own text, a preset's (changed there), or
   * a layer of its own (drafts from before the text held them). */
  at: { in: "text"; start: number; end: number } | { in: "preset"; preset: string } | { in: "layer"; id: string };
};

const FIELD = { positive: "prompt", negative: "negative" } as const;

const bare = (word: string) => word.replace(/^embedding:/i, "").replace(/:-?\d*\.?\d+$/, "");
const read = (text: string) =>
  promptTerms(text).filter((t) => t.kind === "embedding").map((t) => ({ name: bare(t.name), weight: t.weight ?? 1, start: t.start, end: t.end }));

/** Every embedding the draft sends: the positive's, then the negative's. */
export function embeddingsOf(
  f: Pick<GenerateForm, "prompt" | "negative" | "prefix" | "negativePreset" | "blocks">,
  presets: readonly Preset[] | undefined,
): EmbeddingUse[] {
  const written = (side: Side) =>
    read(f[FIELD[side]]).map(({ name, weight, start, end }): EmbeddingUse => ({ name, side, weight, at: { in: "text", start, end } }));
  const preset = (side: Side, ref: GenerateForm["prefix"]) =>
    read(presetText(ref, presets)).map(({ name, weight }): EmbeddingUse => ({
      name, side, weight, at: { in: "preset", preset: presets?.find((p) => p._id === ref?.id)?.name ?? "" },
    }));
  return [
    ...preset("positive", f.prefix),
    ...written("positive"),
    ...f.blocks.flatMap((b): EmbeddingUse[] =>
      b.kind === "embedding" && b.name ? [{ name: b.name, side: "positive", weight: 1, at: { in: "layer", id: b.id } }] : []),
    ...preset("negative", f.negativePreset),
    ...written("negative"),
  ];
}

/** The draft with an embedding written in one of its prompts, once. */
export function withEmbedding(f: GenerateForm, name: string, side: Side): GenerateForm {
  if (embeddingsOf(f, undefined).some((e) => e.side === side && e.name === name && e.at.in !== "preset")) return f;
  const field = FIELD[side];
  return { ...f, [field]: appendPiece(f[field], embeddingWord(name)) };
}

export function withoutEmbedding(f: GenerateForm, e: EmbeddingUse): GenerateForm {
  if (e.at.in === "layer") return { ...f, blocks: removeBlock(f.blocks, e.at.id) };
  if (e.at.in === "preset") return f;
  const field = FIELD[e.side];
  return { ...f, [field]: removeTerms(f[field], [e.at]) };
}

/** Moved to the other prompt, its weight kept. */
export function moveEmbedding(f: GenerateForm, e: EmbeddingUse): GenerateForm {
  if (e.at.in === "preset") return f;
  const to = FIELD[e.side === "positive" ? "negative" : "positive"];
  const written = e.at.in === "text" ? f[FIELD[e.side]].slice(e.at.start, e.at.end) : embeddingWord(e.name);
  // Weighed by a group it leaves (`(bad, embedding:x:1.2)`): its own now.
  const piece = read(written)[0]?.weight === e.weight ? written : `(${embeddingWord(e.name)}:${formatWeight(e.weight)})`;
  const rest = withoutEmbedding(f, e);
  return { ...rest, [to]: appendPiece(rest[to], piece) };
}

export function weighEmbedding(f: GenerateForm, e: EmbeddingUse, weight: number): GenerateForm {
  if (e.at.in !== "text") return f;
  const field = FIELD[e.side];
  const next = bumpWeight(f[field], e.at.start, e.at.end, weight - e.weight);
  return next ? { ...f, [field]: next.text } : f;
}
