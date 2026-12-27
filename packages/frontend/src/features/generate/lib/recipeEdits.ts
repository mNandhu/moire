import { wornTags } from "@/features/characters/lib/outfit";
import type { GenerateForm } from "./generateForm";
import { promptTerms } from "./prompt/promptOutline";

/** The tags of a text, each with its weight where it has one. */
export const terms = (text: string) => promptTerms(text).filter(t => t.kind !== "noise").map(t => t.weight && t.weight !== 1 ? `${t.name}:${t.weight}` : t.name);

/** One list's change as "label +added, −removed"; null when it is the same. */
export function listEdit(label: string, before: string[], after: string[]): string | null {
  const added = after.filter(x => !before.includes(x));
  const removed = before.filter(x => !after.includes(x));
  if (!added.length && !removed.length) return null;
  return `${label} ${[...added.map(x => "+" + x), ...removed.map(x => "−" + x)].join(", ")}`;
}

const was = (label: string, a: unknown, b: unknown, show = (v: unknown) => String(v ?? "default")) =>
  a === b ? null : `${label} ${show(a)} → ${show(b)}`;

/** The words of the layers besides Prefix, Character, Prompt and Style:
 * free text, presets (their text when picked), embeddings. */
const otherLayers = (f: GenerateForm) => f.blocks.flatMap(b =>
  b.kind === "text" ? terms(b.text) : b.kind === "preset" ? terms(b.preset?.text ?? "")
    : b.kind === "embedding" && b.name ? ["embedding:" + b.name] : []);

/** Each style LoRA kept on both sides whose strength or switch changed. */
function loraEdits(before: GenerateForm, after: GenerateForm) {
  return after.loras.flatMap(l => {
    const b = before.loras.find(x => x.name === l.name);
    if (!b) return [];
    return [
      was(`LoRA ${l.name} strength`, b.strength, l.strength),
      !b.off !== !l.off ? `LoRA ${l.name} ${l.off ? "off" : "on"}` : null,
    ];
  });
}

/** What changed for each character picked on both sides: outfit, the
 * identity tags struck, their LoRA switched off. One just picked is left
 * out: the page fills those in, and the Characters line says it came. */
function characterEdits(before: GenerateForm, after: GenerateForm) {
  return after.characters.filter(c => before.characters.includes(c) && !before.fresh.includes(c) && !after.fresh.includes(c))
    .flatMap(c => {
      const old = before.outfits[c];
      const now = after.outfits[c];
      const outfit = (old?.id ?? null) !== (now?.id ?? null)
        ? `${c} outfit ${old?.name ?? "none"} → ${now?.name ?? "none"}`
        : listEdit(`${c} outfit`, wornTags(old), wornTags(now));
      // Struck is "−", given back "+".
      const identity = listEdit(`${c} identity tags`, after.identityOff[c] ?? [], before.identityOff[c] ?? []);
      const lora = before.loraOff.includes(c) !== after.loraOff.includes(c)
        ? `${c} LoRA ${after.loraOff.includes(c) ? "off" : "on"}` : null;
      return [outfit, identity, lora];
    });
}

/** What changed in the recipe from `before` to `after`, one line per part
 * (prompt, prefix, other layers and negative by tag, characters and what
 * each wears, LoRAs with strength and switch, checkpoint, size, sampling,
 * seed, workflow). Batch size, count and name are left out: the model has
 * no use for them. Pure. */
export function recipeEdits(before: GenerateForm, after: GenerateForm): string[] {
  const seed = (f: GenerateForm) => f.seed.mode === "fixed" && f.seed.value != null ? String(f.seed.value) : "random";
  const negative = (f: GenerateForm) => terms([f.negativePreset?.text, f.negative].filter(Boolean).join(", "));
  const sampling = (Object.keys({ ...before.sampling, ...after.sampling }) as (keyof GenerateForm["sampling"])[])
    .map(k => was(k[0].toUpperCase() + k.slice(1), before.sampling[k], after.sampling[k]));
  return [
    listEdit("Prompt", terms(before.prompt), terms(after.prompt)),
    listEdit("Prefix", terms(before.prefix?.text ?? ""), terms(after.prefix?.text ?? "")),
    listEdit("Other layers", otherLayers(before), otherLayers(after)),
    listEdit("Negative", negative(before), negative(after)),
    listEdit("Characters", before.characters, after.characters),
    ...characterEdits(before, after),
    listEdit("LoRAs", before.loras.map(l => l.name), after.loras.map(l => l.name)),
    ...loraEdits(before, after),
    // From unset, a default the page filled in, not the user's pick.
    before.workflow ? was("Workflow", before.workflow, after.workflow) : null,
    before.checkpoint ? was("Checkpoint", before.checkpoint, after.checkpoint) : null,
    was("Size", `${before.width}×${before.height}`, `${after.width}×${after.height}`),
    ...sampling,
    was("Seed", seed(before), seed(after)),
  ].filter((x): x is string => !!x);
}
