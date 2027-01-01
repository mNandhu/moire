import type { PickerOption } from "@/components/ui";
import type { GeneratorSetup, GeneratorSlots, SeedGroup, SlotPath, TextInput } from "./generate";

export type Side = "positive" | "negative";

const samePath = (a: SlotPath | undefined | null, b: SlotPath | undefined | null) =>
  !!a && !!b && a[0] === b[0] && a[1] === b[1];

export const pathKey = (p: SlotPath) => `${p[0]}\u0000${p[1]}`;

/** "#14 text": a node id and the input on it. */
const pathLabel = (p: SlotPath) => `#${p[0]} ${p[1]}`;

/** The text input a slot points at, if the picker lists it. */
export function inputAt(setup: GeneratorSetup, path: SlotPath | undefined): TextInput | undefined {
  return path ? setup.text_inputs.find((t) => samePath(t.path, path)) : undefined;
}

/**
 * The node picker's options for one prompt: what reaches that side of the
 * sampler first, then the rest, dimmed with why. With no sampler found
 * nothing is known to reach anything, so all are listed plainly.
 */
export function pickerOptions(setup: GeneratorSetup, side: Side): PickerOption[] {
  const other: Side = side === "positive" ? "negative" : "positive";
  const reaches = (t: TextInput) => t.reaches === side || t.reaches === "both";
  const why = (t: TextInput) =>
    t.reaches === other ? `Feeds the ${other}` : setup.found.sampler ? "Not used by the sampler" : undefined;
  const option = (t: TextInput, dim: boolean): PickerOption => ({
    value: pathKey(t.path),
    label: t.title,
    detail: t.replaces_link ? `${pathLabel(t.path)}, joined` : pathLabel(t.path),
    hint: dim ? why(t) : undefined,
    dim,
    keywords: `${t.class_type} ${t.text ?? ""}`,
    group: !setup.found.sampler ? "Text inputs" : dim ? "Other text inputs" : `Reach the sampler's ${side}`,
  });
  if (!setup.found.sampler) return setup.text_inputs.map((t) => option(t, false));
  return [
    ...setup.text_inputs.filter(reaches).map((t) => option(t, false)),
    ...setup.text_inputs.filter((t) => !reaches(t)).map((t) => option(t, true)),
  ];
}

/** Slots with ``side`` written at ``input``: a joined text's encoder input is
 * overwritten (``replace_links``), any other input is not. */
export function pickPrompt(slots: GeneratorSlots, side: Side, input: TextInput): GeneratorSlots {
  const links = new Set(slots.replace_links ?? []);
  if (input.replaces_link) links.add(side);
  else links.delete(side);
  return { ...slots, [side]: input.path, replace_links: [...links] };
}

/** Slots with the workflow's own LoRA ``node`` left out, or back in. */
export function leaveOut(slots: GeneratorSlots, node: string, out: boolean): GeneratorSlots {
  const rest = (slots.drop_loras ?? []).filter((n) => n !== node);
  return { ...slots, drop_loras: out ? [...rest, node] : rest };
}

/** Whether the workflow counts as reading tag weights: the user's word, else
 * what its graph tells. */
export const readsWeights = (setup: GeneratorSetup, slots: GeneratorSlots) =>
  slots.reads_weights ?? setup.found.reads_weights ?? true;

/** Slots with tag weights switched on or off; what the graph tells by itself is left to it. */
export function setReadsWeights(setup: GeneratorSetup, slots: GeneratorSlots, on: boolean): GeneratorSlots {
  const next = { ...slots };
  delete next.reads_weights;
  return on === readsWeights(setup, next) ? next : { ...next, reads_weights: on };
}

/** Slots with Generate choosing the image at ``node`` (null: the workflow
 * keeps its own), its strength where the graph most likely has it. */
export function pickStart(setup: GeneratorSetup, slots: GeneratorSlots, node: string | null): GeneratorSlots {
  const next = { ...slots };
  delete next.image;
  delete next.denoise;
  if (node === null) return next;
  next.image = [node, "image"];
  const only = setup.strengths.length === 1 ? setup.strengths[0].path : undefined;
  const denoise = slots.denoise ?? setup.proposed.denoise ?? only;
  if (denoise) next.denoise = denoise;
  return next;
}

/** Whether every input of a seed group is ticked (Moiré writes it). */
export function groupTicked(slots: GeneratorSlots, group: SeedGroup): boolean {
  const on = new Set((slots.seeds ?? []).map(pathKey));
  return group.inputs.every((i) => on.has(pathKey(i.path)));
}

export function tickGroup(slots: GeneratorSlots, group: SeedGroup, on: boolean): GeneratorSlots {
  const paths = group.inputs.map((i) => i.path);
  const keys = new Set(paths.map(pathKey));
  const rest = (slots.seeds ?? []).filter((p) => !keys.has(pathKey(p)));
  return { ...slots, seeds: on ? [...rest, ...paths] : rest };
}

export type CheckItem = { label: string; ok: boolean; note?: boolean };

/** "Before it can be used": what the slots have, and what's still missing.
 * ``note`` items don't block saving. The server checks the same rules on
 * save (``check_slots``); the ones a pick here can break are mirrored. */
export function checklist(setup: GeneratorSetup, slots: GeneratorSlots): CheckItem[] {
  const items: CheckItem[] = [
    slots.positive
      ? { label: "Positive prompt found", ok: true }
      : { label: "Positive prompt: choose a node", ok: false },
    slots.negative
      ? { label: "Negative prompt found", ok: true }
      : { label: "Negative prompt: choose a node", ok: false },
    ...(samePath(slots.positive, slots.negative)
      ? [{ label: "Positive and negative can't be the same input", ok: false }]
      : []),
    setup.outputs.some((o) => o.saves)
      ? { label: "Saves into the ComfyUI output library", ok: true }
      : { label: "No Save Image node: add one in ComfyUI", ok: false },
    slots.lora_model
      ? { label: "LoRA insertion point found", ok: true }
      : slots.lora_text
        ? { label: "LoRAs go into the prompt as tags", ok: true }
        : { label: "No LoRA insertion point: LoRAs are off", ok: true, note: true },
  ];
  const ckpt = setup.found.checkpoint;
  if (ckpt?.installed === false && !slots.checkpoint) {
    items.push({ label: `Its checkpoint isn't on ComfyUI: choose one in Generate`, ok: false });
  }
  const dropped = new Set(slots.drop_loras ?? []);
  const absent = (setup.found.loras ?? []).filter((l) => l.installed === false && !dropped.has(l.node));
  if (absent.length) {
    items.push({ label: `${absent.length} of its LoRAs ${absent.length === 1 ? "isn't" : "aren't"} on ComfyUI: leave ${absent.length === 1 ? "it" : "them"} out`, ok: false });
  }
  if (!slots.seeds?.length) items.push({ label: "No seed is randomized: every image repeats", ok: true, note: true });
  if (slots.image && !slots.denoise) items.push({ label: "Starting image: choose where its strength goes", ok: false });
  for (const img of setup.input_images) {
    if (img.node === slots.image?.[0]) continue;
    items.push({ label: `Always uses its own input image: ${img.title} #${img.node}`, ok: true, note: true });
  }
  return items;
}

/** Whether the checklist lets the Generator be saved. */
export const canSave = (items: readonly CheckItem[]) => items.every((i) => i.ok);

/** The setup page's name for a new workflow: the family's, the imported
 * file it matches, the uploaded file's, its Save Image prefix, or a plain
 * fallback. */
export function defaultName(setup: GeneratorSetup): string {
  const s = setup.source;
  const file = s.kind === "image" ? (s.family_name || s.file_name) : s.filename;
  if (file) return file.replace(/\.json$/i, "");
  const prefix = setup.outputs.find((o) => o.saves && o.prefix)?.prefix;
  if (prefix) return prefix.split("/").filter(Boolean).pop() ?? prefix;
  return "Workflow";
}

/** The slots Generate's sampling settings can reach. */
export const SAMPLING_KEYS = ["sampler", "scheduler", "steps", "cfg", "clip_skip"] as const;

/**
 * The slots a setup saves: with LoRAs on and an insertion point found, its
 * model / CLIP refs (and no prompt-text LoRAs); otherwise no LoRA refs.
 */
export function finalSlots(
  slots: GeneratorSlots,
  lorasOn: boolean,
  lora: GeneratorSetup["found"]["lora"],
): GeneratorSlots {
  const out: GeneratorSlots = { ...slots };
  if (!lorasOn || !lora) {
    delete out.lora_model;
    delete out.lora_clip;
  } else {
    out.lora_model = lora.model.ref;
    out.lora_clip = lora.clip?.ref ?? null;
    delete out.lora_text;
  }
  return out;
}

/** The origin line of an image-made workflow that matches no family or file. */
export const FROM_AN_IMAGE = "From an image";

/** The setup page's line under its title: where the workflow came from. */
export function workflowOrigin(source: GeneratorSetup["source"] | undefined): string | undefined {
  return source?.kind === "image"
    ? source.family_name || source.file_name
      ? `From ${source.family_name || source.file_name}`
      : FROM_AN_IMAGE
    : source?.kind === "upload"
      ? (source.filename ?? "Uploaded file")
      : undefined;
}
