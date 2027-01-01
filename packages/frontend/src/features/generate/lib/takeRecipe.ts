import type { GenerateForm } from "./generateForm";

/** What of an image can be taken on its own, in the order offered. */
export const TAKE_PARTS = ["prompt", "characters", "loras", "negative", "checkpoint", "sampling", "size", "seed"] as const;
export type TakePart = (typeof TAKE_PARTS)[number];

/** How it was made, not what it is of. */
const SETTINGS: readonly TakePart[] = ["checkpoint", "sampling", "size"];

/** Each as it reads in a sentence. */
export const TAKE_LABELS: Record<TakePart, string> = {
  prompt: "prompt", characters: "characters", loras: "LoRAs", negative: "negative",
  checkpoint: "checkpoint", sampling: "sampling", size: "size", seed: "seed",
};

/** "prompt, size and seed": the parts taken, in words. Pure. */
export function partsText(parts: readonly TakePart[]): string {
  if (parts.length === TAKE_PARTS.length) return "prompt, settings and seed";
  const whole = SETTINGS.every((p) => parts.includes(p));
  const words = parts.flatMap((p) => (!whole || !SETTINGS.includes(p) ? [TAKE_LABELS[p]] : p === SETTINGS[0] ? ["settings"] : []));
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The form's fields each part is. The prompt's are its layers too, the
 * style whose words are its prefix among them; a
 * checkpoint comes with the workflow it ran on. */
const FIELDS: Record<TakePart, readonly (keyof GenerateForm)[]> = {
  prompt: ["prefix", "blocks", "prompt", "remix", "from", "style"],
  characters: ["characters", "outfits", "identityOff", "loraOff", "fresh"],
  loras: ["loras"],
  negative: ["negativePreset", "negative"],
  checkpoint: ["workflow", "checkpoint"],
  sampling: ["sampling"],
  size: ["width", "height"],
  seed: ["seed"],
};

/** Any parts of an image's recipe taken into the draft, whose others stay, as do
 * its count and batch size.
 * Another prompt or cast leaves the batch to be named again. Pure. */
export function takeParts(recipe: GenerateForm, form: GenerateForm, parts: readonly TakePart[]): GenerateForm {
  const taken = Object.fromEntries(parts.flatMap((p) => FIELDS[p]).map((k) => [k, recipe[k]])) as Partial<GenerateForm>;
  const next = { ...form, ...taken };
  if (parts.includes("prompt") || parts.includes("characters")) next.name = null;
  // The layers can be one's and what goes in them the other's.
  const has = (kind: "character" | "style") => next.blocks.some((b) => b.kind === kind);
  if (next.characters.length && !has("character")) next.blocks = [{ kind: "character" }, ...next.blocks];
  if (next.loras.length && !has("style")) next.blocks = [...next.blocks, { kind: "style" }];
  return next;
}
