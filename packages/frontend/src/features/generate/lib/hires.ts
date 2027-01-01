/** Hires: what the button runs, and what it remembers. Pure. */
import type { HiresOptions } from "./generate";

/** ComfyUI's denoise: how much of the image is drawn anew. */
export const DENOISES = [0.35, 0.45, 0.6];
const SCALES = [1.25, 1.5, 2, 3];

/** The last choice, kept per base model. */
export type HiresChoice = { scale: number; denoise: number; workflow?: string };
const START: HiresChoice = { scale: 1.5, denoise: 0.35 };

/** What is kept, from storage: each entry checked. */
export function parseChoices(raw: string): Record<string, HiresChoice> {
  const all = JSON.parse(raw) as unknown;
  if (!all || typeof all !== "object" || Array.isArray(all)) return {};
  return Object.fromEntries(Object.entries(all as Record<string, Partial<HiresChoice> | null>).flatMap(([base, c]) =>
    c && typeof c.scale === "number" && DENOISES.includes(c.denoise!)
      ? [[base, { scale: c.scale, denoise: c.denoise!, ...(typeof c.workflow === "string" ? { workflow: c.workflow } : {}) }]]
      : []));
}

export const baseKey = (o: HiresOptions) => o.base ?? "";

/** The sizes this image can go to. */
export const scalesFor = (o: HiresOptions) => SCALES.filter((s) => s <= o.max_scale);

/** As the server works it out: in steps of 8. */
export const sizeAt = (o: HiresOptions, scale: number) =>
  [o.width, o.height].map((n) => Math.max(8, Math.round((n * scale) / 8) * 8)).join("×");

/** The last choice for this base model, held to what the image can take.
 * `picked`: the workflow chosen for this very image. A kept one that doesn't
 * suit it gives way to one that does; with none, no workflow is assumed. */
export function choiceFor(o: HiresOptions, kept: HiresChoice | undefined, picked?: string): HiresChoice & { workflow: string | undefined } {
  const c = kept ?? START;
  const scales = scalesFor(o);
  return {
    ...c,
    scale: scales.includes(c.scale) ? c.scale : (scales[scales.length - 1] ?? c.scale),
    workflow: (o.workflows.find((w) => w._id === picked)
      ?? o.workflows.find((w) => w.suits && w._id === c.workflow)
      ?? o.workflows.find((w) => w.suits)
      ?? o.workflows.find((w) => w._id === c.workflow))?._id,
  };
}

/** "1.5x, 0.35 denoise, same model": what a click runs, and on what. */
export const hiresText = (c: HiresChoice, on: string | null) => `${c.scale}x, ${c.denoise} denoise, ${on ?? "same model"}`;
