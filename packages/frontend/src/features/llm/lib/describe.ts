/**
 * The Describe box's pure parts: whether an edit preview still fits the
 * draft, and a written proposal taken into the draft. Pure.
 */
import { setCharacters } from "@/features/generate/lib/composerEdits";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import type { EditRequest } from "./llmApi";

/** What an edit preview was asked about, besides the words of the ask. */
type EditInputs = Omit<EditRequest, "text" | "variants">;
const EDIT_INPUTS = [
  "current",
  "layers",
  "negative_tags",
  "characters",
  "reference_id",
  "checkpoint",
  "workflow",
] as const satisfies readonly (keyof EditInputs)[];

/** Whether the draft (or what's attached) changed since `sent` was asked:
 * its edits would apply to a prompt the model never saw. */
export function editStale(sent: EditRequest, now: EditInputs): boolean {
  return EDIT_INPUTS.some((k) => JSON.stringify(sent[k]) !== JSON.stringify(now[k]));
}

/** The draft with a written proposal taken in: its words in place of the
 * prompt (`replace`) or after it (`append`), its characters added to the
 * cast. A proposal with no usable words leaves the prompt as it is. */
export function mergeProposal(
  f: GenerateForm,
  words: string,
  mode: "replace" | "append",
  characters: readonly string[],
): GenerateForm {
  const prompt = !words.trim()
    ? f.prompt
    : mode === "replace" || !f.prompt.trim()
      ? words
      : `${f.prompt.trim().replace(/,\s*$/, "")}, ${words}`;
  const cast = [...f.characters, ...characters.filter((c) => !f.characters.includes(c))].slice(0, MAX_CHARACTERS);
  return setCharacters({ ...f, prompt }, cast);
}
