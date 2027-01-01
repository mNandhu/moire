/** Hires: what the button runs, and what it remembers. Pure. */
import type { HiresOptions } from "./generate";

/** How much of the image is drawn anew. */
export const STRENGTHS = [
  { value: "light", label: "Light", denoise: 0.35 },
  { value: "medium", label: "Medium", denoise: 0.45 },
  { value: "strong", label: "Strong", denoise: 0.6 },
] as const;
type Strength = (typeof STRENGTHS)[number]["value"];

const SCALES = [1.25, 1.5, 2, 3];

/** The last choice, kept per base model. */
export type HiresChoice = { scale: number; strength: Strength; workflow?: string };
const START: HiresChoice = { scale: 1.5, strength: "light" };

/** What is kept, from storage: each entry checked. */
export function parseChoices(raw: string): Record<string, HiresChoice> {
  const all = JSON.parse(raw) as unknown;
  if (!all || typeof all !== "object" || Array.isArray(all)) return {};
  return Object.fromEntries(Object.entries(all as Record<string, Partial<HiresChoice> | null>).flatMap(([base, c]) =>
    c && typeof c.scale === "number" && STRENGTHS.some((s) => s.value === c.strength)
      ? [[base, { scale: c.scale, strength: c.strength!, ...(typeof c.workflow === "string" ? { workflow: c.workflow } : {}) }]]
      : []));
}

export const baseKey = (o: HiresOptions) => o.base ?? "";

/** The sizes this image can go to. */
export const scalesFor = (o: HiresOptions) => SCALES.filter((s) => s <= o.max_scale);

/** As the server works it out: in steps of 8. */
export const sizeAt = (o: HiresOptions, scale: number) =>
  [o.width, o.height].map((n) => Math.max(8, Math.round((n * scale) / 8) * 8)).join("×");

/** The last choice for this base model, held to what the image can take. */
export function choiceFor(o: HiresOptions, kept: HiresChoice | undefined): HiresChoice & { workflow: string | undefined } {
  const c = kept ?? START;
  const scales = scalesFor(o);
  return {
    ...c,
    scale: scales.includes(c.scale) ? c.scale : (scales[scales.length - 1] ?? c.scale),
    workflow: (o.workflows.find((w) => w._id === c.workflow) ?? o.workflows[0])?._id,
  };
}

/** "1.5x, light, same model": what a click runs. */
export const hiresText = (c: HiresChoice, model: string | null) => `${c.scale}x, ${c.strength}, ${model ?? "same model"}`;
