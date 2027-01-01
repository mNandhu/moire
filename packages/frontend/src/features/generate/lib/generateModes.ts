/** Generate's Manual and Image to image: one draft, with a workflow, size and
 * sampling of its own in each. Pure but for the stored setups. */
import { readLocalPref, writeLocalPref } from "@/lib/localPref";
import { baseOf, fits, type Book } from "./baseModels";
import { switchWorkflow } from "./composerEdits";
import type { Generator } from "./generate";
import { restore } from "./generateDraft";
import { freshForm, type GenerateForm } from "./generateForm";
import { runBarOf } from "./generatorRunBar";
import { startSize } from "./startImage";

export type GenerateMode = "manual" | "image" | "conversation";

/** What a mode keeps to itself; the prompt, characters, LoRAs and checkpoint
 * go along from one to the other. */
type Setup = Pick<GenerateForm, "workflow" | "checkpoint" | "sampling" | "perRequest" | "width" | "height" | "start">;
type Side = "text" | "image";
export type Setups = Partial<Record<Side, Setup>>;

const KEY = "moire.generate.modes";

const setupOf = ({ workflow, checkpoint, sampling, perRequest, width, height, start }: Setup): Setup =>
  ({ workflow, checkpoint, sampling, perRequest, width, height, start });

/** Whether the draft is one that draws over an image. */
export const fromImage = (f: Pick<GenerateForm, "start" | "overImage" | "workflow">, generators: readonly Generator[] | undefined) =>
  !!f.start || !!f.overImage || generators?.find((g) => g._id === f.workflow)?.starts === "needs";

export function readSetups(): Setups {
  try {
    const v = JSON.parse(readLocalPref(KEY) ?? "null") as Setups | null;
    const side = (s: Side) => (v?.[s] && typeof v[s] === "object" ? { [s]: setupOf(restore({ ...freshForm(), ...v[s] })) } : {});
    return { ...side("text"), ...side("image") };
  } catch {
    return {};
  }
}

/** Puts aside how the draft is set up, for when its mode is back. */
export function keepSetup(f: GenerateForm, generators: readonly Generator[] | undefined): Setups {
  const setups = { ...readSetups(), [fromImage(f, generators) ? "image" : "text"]: setupOf(f) };
  writeLocalPref(KEY, JSON.stringify(setups));
  return setups;
}

/** The workflows a mode offers: every one for text but those that need an
 * image, those that can start from one for images. The chosen one stays. */
export const workflowsFor = (mode: GenerateMode, generators: readonly Generator[], chosen: string): Generator[] =>
  generators.filter((g) => g._id === chosen || (mode === "image" ? !!g.starts : g.starts !== "needs"));

/** The draft in the other mode, on `to` or the workflow it last had there,
 * else the one that suits its base model best. Its sampling comes back with
 * it while the checkpoint is the same. */
export function switchMode(
  f: GenerateForm,
  side: Side,
  generators: readonly Generator[],
  setups: Setups,
  installed: readonly string[],
  book: Omit<Book, "own">,
  to?: string,
): GenerateForm {
  const at = generators.find((g) => g._id === f.workflow);
  const used = at && !at.slots.checkpoint ? at.fixed.checkpoint : f.checkpoint;
  const base = baseOf(used, book.profiles);
  const was = setups[side];
  const runs = workflowsFor(side === "image" ? "image" : "manual", generators, "")
    .filter((g) => g._id === to || (g.ready && fits(g.bases, base, book.profiles)));
  const byId = (id: string | undefined) => runs.find((g) => g._id === id);
  // Without the profiles nothing says which suits a checkpoint picked already.
  const next = byId(to) ?? byId(was?.workflow)
    ?? (side === "image" && (book.profiles || !used) ? runs.find((g) => g.starts === "needs") : undefined)
    ?? byId(at?._id) ?? runs.find((g) => g.kind === "builtin") ?? runs[0]
    ?? generators.find((g) => g.kind === "builtin") ?? at;
  const moved = next && next !== at ? switchWorkflow(f, next._id, next, installed, book) : f;
  const same = was && was.workflow === moved.workflow && was.checkpoint === moved.checkpoint;
  const sized = runBarOf(next).size;
  // An image's size goes with it; text's own is never that of a hires.
  const size = side === "image" ? (was?.start ? was : f) : (was ?? startSize(f.width, f.height) ?? f);
  return {
    ...moved,
    ...(same ? { sampling: was.sampling, perRequest: was.perRequest } : {}),
    ...(sized ? { width: size.width, height: size.height } : {}),
    start: side === "image" ? (was?.start ?? null) : null,
    overImage: side === "image",
  };
}
