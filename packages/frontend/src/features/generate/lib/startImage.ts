/** Generate starting from an image: Hires, Image to image, and the starting
 * image's own controls. Pure. */
import { stemOf } from "@/features/metadata/lib/modelNames";
import { baseOf, defaultsOf, fitLoras, fits, loraBases, samplingDefaults } from "./baseModels";
import { batchCast } from "./batches";
import type { Batch, Generator, ModelProfiles, Output, RemixDoc, Sampling, StyleLora } from "./generate";
import type { GenerateForm } from "./generateForm";
import { runBarOf } from "./generatorRunBar";
import { formFromBatch, formFromRemix } from "./remixForm";

export type Size = { width: number; height: number };
type Shape = { width?: number | null; height?: number | null };

/** How much of it is drawn anew to begin with. */
export const START_DENOISE = 0.5;
/** Hires keeps what is there and adds to it. */
const HIRES = { scale: 1.5, denoise: 0.35 };

/** About what checkpoints draw at: a larger image starts scaled down to it. */
const AREA = 1024 * 1024;
/** The longest side a size button asks for. */
const MAX_SIDE = 4096;
const SCALES = [1, 1.25, 1.5, 2, 3];

/** The size to draw over an image of `width` x `height` at: its shape, no
 * larger than a megapixel, in steps of 8. Undefined when it isn't known. */
export function startSize(width: number | null | undefined, height: number | null | undefined): Size | undefined {
  if (!width || !height) return undefined;
  const by = Math.min(1, Math.sqrt(AREA / (width * height)));
  const [w, h] = [width, height].map((n) => Math.max(64, Math.round((n * by) / 8) * 8));
  return { width: w, height: h };
}

/** The draft starting from `start` (null: one is still to be chosen), at `size` if given. */
export const withStart = (f: GenerateForm, start: GenerateForm["start"], size?: Size): GenerateForm => ({ ...f, start, overImage: true, ...size });

/** The image `scale` times larger, in the steps of 8 a latent takes. */
export const sizeAt = (image: Size, scale: number): Size => ({
  width: Math.max(64, Math.round((image.width * scale) / 8) * 8),
  height: Math.max(64, Math.round((image.height * scale) / 8) * 8),
});

/** The sizes offered for the image, and which of them `size` is. */
export function scalesOf(image: Size, size: Size) {
  const all = SCALES.map((scale) => ({ scale, size: sizeAt(image, scale) })).filter((o) => Math.max(o.size.width, o.size.height) <= MAX_SIDE);
  return { all, on: all.find((o) => o.size.width === size.width && o.size.height === size.height)?.scale };
}

/** How many times wider than the image it was drawn over; null for the same
 * size, give or take the steps of 8, or when not known. */
export function scaleOf(from: number | null | undefined, to: number | null | undefined): number | null {
  const by = from && to ? Math.round((to / from) * 20) / 20 : 1;
  return by === 1 ? null : by;
}

/** Whether a size button makes it any larger. */
export const canGrow = (image: Size) => scalesOf(image, image).all.some((o) => o.scale > 1);

/** "hires": the image again, larger. "redraw": over it, at its shape. */
export type StartKind = "hires" | "redraw";

/** The workflows that can: a larger image needs one that takes the size. */
export const startsFor = (generators: readonly Generator[] | undefined, kind: StartKind): Generator[] =>
  (generators ?? []).filter((g) => g.ready && g.starts && (kind === "redraw" || runBarOf(g).size));

const usesLoras = (doc: RemixDoc) => doc.loras.length > 0 || !!doc.batch?.inputs.loras.length;

/** Where the image is drawn over. Of those of its base model that take its
 * LoRAs: Hires goes to one set up to take an image, before its `own`
 * rewired; Image to image to its own first. `suits`: false when none does
 * (or nothing says its base model): one that can, for the user to change. */
export function startTarget(
  generators: readonly Generator[] | undefined,
  doc: RemixDoc,
  own: Generator | undefined,
  kind: StartKind,
  profiles: ModelProfiles | undefined,
): { target: Generator; suits: boolean } | undefined {
  const all = startsFor(generators, kind);
  const mine = all.find((g) => g === own);
  const suited = all.filter((g) => g !== mine && doc.base && fits(g.bases, doc.base, profiles) && (!usesLoras(doc) || runBarOf(g).loras));
  const made = suited.find((g) => g.starts === "needs");
  const best = (kind === "hires" ? made ?? mine : mine ?? made) ?? suited[0];
  if (best) return { target: best, suits: true };
  const any = all.find((g) => g.kind === "builtin") ?? all[0];
  return any && { target: any, suits: false };
}

/** The LoRAs the image's file names that its batch doesn't: its workflow
 * loaded them itself, which another one won't. */
function ownLoras(doc: RemixDoc): StyleLora[] {
  const inputs = doc.batch?.inputs;
  const sent = [
    ...(inputs?.loras ?? []).map((l) => l.name),
    ...(inputs ? batchCast(inputs) : []).flatMap((c) => (c.lora ? [c.lora.name] : [])),
    ...[...(inputs?.positive_text ?? "").matchAll(/<lora:([^:>]+)/gi)].map((m) => m[1]),
  ].map(stemOf);
  return doc.loras.filter((l) => !sent.includes(stemOf(l.name))).map((l) => ({ name: l.name, strength: l.strength, preset: null }));
}

/** One of the image's base model where ComfyUI lacks its own checkpoint: what
 * the workflow came with, else the first there is. */
function standIn(doc: RemixDoc, target: Generator, profiles: ModelProfiles | undefined): string | undefined {
  const like = (profiles?.checkpoints ?? []).filter((c) => doc.base && fits([doc.base], c.base, profiles) && c.base && fits(target.bases, c.base, profiles));
  return (like.find((c) => c.name === target.checkpoint_default) ?? like[0])?.name;
}

/** Two base models, one built on the other or either not known. */
const related = (a: string | null, b: string | null, profiles: ModelProfiles | undefined) => !a || !b || fits([a], b, profiles) || fits([b], a, profiles);

/** The composer for drawing over an image with `target`: its whole recipe,
 * as its batch's composer had it or as its file says, its LoRAs with it
 * whether or not ComfyUI has them (the LoRA list marks those). On a checkpoint
 * of another base model they are switched off, and the sampling is that
 * checkpoint's. `own`: it is the workflow that made it, whose graph loads its
 * own LoRAs. */
export function formFromStart(
  doc: RemixDoc,
  target: Generator,
  own: boolean,
  kind: StartKind,
  image: Shape,
  current: GenerateForm,
  profiles?: ModelProfiles,
): GenerateForm {
  const batch = doc.batch && !doc.batch.inputs.test ? doc.batch : null;
  const base = batch ? formFromBatch(batch.inputs, null, target._id) : formFromRemix(doc, target, "new", current, own);
  const exposed = Object.keys(target.sampling ?? {});
  const picks = runBarOf(target).checkpoint;
  const checkpoint = (own && (doc.checkpoint || !picks) ? null : (doc.checkpoint ?? standIn(doc, target, profiles))) ?? base.checkpoint;
  const moved: Partial<GenerateForm> = own ? { checkpoint } : {
    checkpoint,
    sampling: Object.fromEntries(Object.entries(doc.sampling).filter(([k]) => target.kind === "builtin" || exposed.includes(k))) as Sampling,
    loras: batch ? [...base.loras, ...ownLoras(doc)] : ownLoras(doc),
  };
  const runs = picks ? checkpoint : target.fixed.checkpoint;
  const on = baseOf(runs, profiles);
  const alien: Partial<GenerateForm> = related(doc.base, on, profiles) ? {} : {
    sampling: samplingDefaults(defaultsOf(runs, profiles), target.sampling),
    // They ran with the image's: no base model said for one still says that.
    loras: fitLoras(moved.loras ?? base.loras, on, profiles).map((l) => (l.off || loraBases(l.name, profiles).length ? l : { ...l, off: "base" })),
  };
  const known = image.width && image.height ? { width: image.width, height: image.height } : null;
  const seed = batch?.seed ?? doc.seed;
  const hires = kind === "hires";
  const largest = known && hires ? scalesOf(known, known).all.filter((o) => o.scale <= HIRES.scale).pop()?.size : undefined;
  return {
    ...base,
    ...moved,
    ...alien,
    ...(hires ? largest : startSize(image.width, image.height)),
    seed: hires && seed != null ? { mode: "fixed", value: seed } : { mode: "random", value: null },
    count: 1,
    perRequest: hires ? 1 : null,
    remix: null,
    start: { image: doc.image_id, denoise: hires ? HIRES.denoise : START_DENOISE },
  };
}

/** What the user should know of a draft opened so; null: nothing. */
export function startNote(doc: RemixDoc, suits: boolean, checkpoint?: string | null): string | null {
  const said = [
    !suits && (doc.base ? `No workflow here is set up for ${doc.base}. Choose the one to run.` : "Nothing says which model made this image. Check the workflow and checkpoint."),
    doc.model && !doc.checkpoint && `ComfyUI doesn't have its checkpoint, ${stemOf(doc.model)}.${checkpoint && stemOf(checkpoint) !== stemOf(doc.model) ? ` The draft is on ${stemOf(checkpoint)}.` : ""}`,
    doc.prompt_from === "ai_tags" && doc.prompt && "It has no prompt, so its AI tags are used.",
  ].filter(Boolean);
  return said.length ? said.join(" ") : null;
}

/** An image made from the starting image, and the denoise it was made at. */
export type Take = { out: Output; denoise: number };

/** What batches made of it that can be shown, as they are given: newest
 * batch first, and each one's last image first. */
export const takesOf = (batches: readonly (Pick<Batch, "requests" | "inputs"> | undefined)[]): Take[] =>
  batches.flatMap((b) => (b?.requests ?? []).flatMap((r) => r.outputs)
    .filter((o) => o.in_library && !o.hidden && !o.quarantined)
    .map((out) => ({ out, denoise: b!.inputs.start?.denoise ?? 1 })).reverse());
