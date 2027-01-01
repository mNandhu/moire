/**
 * Generation (ComfyUI) API: types, fetchers and the polled queries. The
 * browser never talks to ComfyUI; everything goes through `/api/v1/generate`.
 */
import type { AskedDownload, BatchDownload } from "./downloads";
import { GEN_KEY } from "./generateKeys";
import { testState } from "./generatorRunBar";
import { queryOptions, keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, apiJson, httpError, isNotFound, jsonInit, retryUnlessNotFound } from "@/lib/api";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { NewEstimate } from "./eta";
import type { PresetRef } from "./generateForm";
import type { ModelPageKind } from "./modelPage";

const BASE = "/api/v1/generate";

export type ComfySettings = {
  address: string;
  /** Header names with masked values; send the mask back to keep a value. */
  headers: Record<string, string>;
  output_library_id: string | null;
  output_path: string | null;
  builtin_per_request: number;
  /** PEM file verifying an HTTPS ComfyUI with a self-signed certificate. */
  ca_cert: string;
  /** Fetch finished images from ComfyUI when they aren't in the output folder. */
  download_outputs: boolean;
  /** ComfyUI's own output folder as Moiré sees it (found from the first
   * output a library holds); "" until known. */
  output_root: string;
  /** What a character picked in Generate starts wearing. */
  new_character_outfit: "none" | "default";
};

export const HEADER_MASK = "••••";

type Progress = { value: number; max: number; node?: string } | null;

export type ActiveBatch = {
  _id: number;
  name: string;
  test: boolean;
  state: BatchState;
  requests: number;
  finished: number;
  failed: number;
  progress: Progress;
  /** Seconds left on it; null when some request has no estimate. */
  eta?: number | null;
  /** ComfyUI is making one of its images now. */
  running?: boolean;
  /** Seconds until its first image starts and its last is done, its turns
   * among the other batches counted; null when some estimate is missing. */
  starts_in?: number | null;
  done_in?: number | null;
  /** Seconds its running request is past its estimate. */
  over?: number;
  width?: number | null;
  height?: number | null;
  /** One per image asked, in request order, with its thumbnail once in the library. */
  frames: QueueFrame[];
  /** The model ComfyUI downloads for it now. */
  download?: BatchDownload | null;
};

export type QueueFrame = { state: "done" | "failed" | "cancelled" | "making" | "waiting"; thumb: string | null };

export type ComfyStatus = {
  configured: boolean;
  connected: boolean;
  error: string | null;
  busy: boolean;
  queue_remaining: number;
  active: ActiveBatch[];
  /** Seconds left on the whole queue; null when some of it can't be told. */
  eta?: number | null;
};

type LoraMatch = { stem: string; images: number; files: string[]; name: string | null };

export type ComfyModels = {
  checkpoints: string[];
  loras: string[];
  embeddings: string[];
  /** Loaded without a checkpoint loader: images name them as their model. */
  diffusion_models: string[];
  /** ComfyUI's samplers and schedulers, in its order. */
  samplers: string[];
  schedulers: string[];
  matching: LoraMatch[];
};

type GeneratorTest = {
  batch_id: number;
  state: RequestState;
  error: RequestError | null;
  progress: Progress;
  outputs: number;
  image_id: string | null;
};

export type Generator = {
  _id: string;
  name: string;
  kind: "builtin" | "custom";
  ready: boolean;
  slots: GeneratorSlots;
  /** Whether it starts from an image: it "needs" one, "can" (Moiré rewires
   * it), or null. */
  starts: "needs" | "can" | null;
  /** The graph's own value for each sampling setting it exposes. */
  sampling: Sampling;
  /** Where a custom Generator came from (null for the built-in). */
  source: GeneratorOrigin | null;
  /** A custom Generator's own prompt, from its source. */
  defaults: { base: string; negative: string } | null;
  /** What the workflow sets itself where Moiré has no slot (shown read-only). */
  fixed: { checkpoint: string | null; size: string | null };
  /** The checkpoint slot's own value: what a remix into it, and its test run, start on. */
  checkpoint_default: string | null;
  test: GeneratorTest | null;
  /** The base models it runs, each with all built on it; empty: any. */
  bases: string[];
  /** Said by the user; else read from its checkpoint. */
  bases_set: boolean;
};

/** ``[node id, input name]`` in the Generator's graph. */
export type SlotPath = [string, string];
/** ``[node id, output index]``: where Moiré's LoRA chain starts. */
type OutputRef = [string, number];

export type GeneratorSlots = Partial<{
  positive: SlotPath;
  negative: SlotPath;
  /** Prompt slots whose path is a link Moiré overwrites (a run-time join). */
  replace_links: ("positive" | "negative")[];
  seeds: SlotPath[];
  width: SlotPath;
  height: SlotPath;
  batch_size: SlotPath;
  per_request: number;
  checkpoint: SlotPath;
  /** The Load Image a starting image goes in, and how much of it is drawn anew. */
  image: SlotPath;
  denoise: SlotPath;
  sampler: SlotPath;
  scheduler: SlotPath;
  steps: SlotPath;
  cfg: SlotPath;
  /** Only where Moiré can't find it itself. */
  clip_skip: SlotPath;
  lora_model: OutputRef;
  lora_clip: OutputRef | null;
  /** No insertion point: LoRAs go into the positive prompt as `<lora:name:strength>`. */
  lora_text: boolean;
  /** The workflow's own LoRA loaders left out (not on the connected ComfyUI). */
  drop_loras: string[];
  /** The user's word on whether the prompt's tag weights are read; unset, the graph tells. */
  reads_weights: boolean;
}>;

type GeneratorOrigin =
  | {
      kind: "image";
      image_id: string;
      family: string | null;
      family_name: string | null;
      /** The imported workflow file an unnamed family matches. */
      file_name?: string | null;
      workflow_sig: string | null;
    }
  | { kind: "upload"; filename: string | null };

/** What setup is given: a library image, or an uploaded Export (API) file. */
export type GeneratorSourceIn = { image_id: string } | { graph: unknown; filename?: string };

type NodeRef = { node: string; title: string };

type FoundPrompt = { path: SlotPath; replaces_link: boolean; text?: string | null; from?: "rule" };

export type TextInput = {
  path: SlotPath;
  class_type: string;
  title: string;
  text: string | null;
  /** Writing here replaces a link (the text is joined at run time). */
  replaces_link: boolean;
  /** Which of the sampler's prompts it feeds; null: neither. */
  reaches: "positive" | "negative" | "both" | null;
};

export type SeedGroup = {
  value: number;
  inputs: { path: SlotPath; value: number; used_by: NodeRef[] }[];
};

export type GeneratorSetup = {
  /** The slots shown: the saved ones when editing, else the proposal. */
  slots: GeneratorSlots;
  proposed: GeneratorSlots;
  found: {
    sampler: NodeRef | null;
    positive?: FoundPrompt | null;
    negative?: FoundPrompt | null;
    /** The model loader's checkpoint input, offered as a slot (never chosen for the user). */
    checkpoint?: { path: SlotPath; value: string; installed?: boolean | null };
    /** The workflow's own LoRAs; ``installed`` null before ComfyUI was reached. */
    loras?: { node: string; name: string; strength: number | null; installed?: boolean | null }[];
    lora?: {
      loader: NodeRef;
      model: { ref: OutputRef; title: string };
      clip: { ref: OutputRef; title: string } | null;
    };
    /** Whether tag weights count as read when the user hasn't said. */
    reads_weights?: boolean;
    /** Whether Generate can set a clip skip. */
    clip_skip?: boolean;
  };
  text_inputs: TextInput[];
  seeds: SeedGroup[];
  outputs: { node: string; title: string; saves: boolean; prefix: string | null }[];
  input_images: { node: string; title: string; image: string | null }[];
  /** The inputs a starting image's strength could go in. */
  strengths: { path: SlotPath; title: string; value: number }[];
  source: GeneratorOrigin;
  defaults: { base: string; negative: string };
  /** Tags in the default Base that the Character and Outfit blocks add. */
  offer: string[];
  base_without: string;
  /** The base models the user set (empty: any); null: `bases_read` counts. */
  bases: string[] | null;
  /** Those its own checkpoint points to. */
  bases_read: string[];
};

/** Sampler settings; one left out stays as the Generator's graph has it. */
export type Sampling = Partial<{ sampler: string; scheduler: string; steps: number; cfg: number;
  /** As ComfyUI counts: -2 is the last layer but one; 0 the model's own. */
  clip_skip: number }>;

type RequestState =
  | "pending"
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "lost";

export type BatchState = "running" | "paused" | "done" | "failed" | "cancelled";

type RequestError = {
  node: string;
  class_type: string | null;
  type: string | null;
  message: string;
};

export type Output = {
  idx: number;
  image_id: string;
  filename: string;
  in_library: boolean;
  /** Not in the library yet, shortly after its request finished. */
  arriving: boolean;
  /** Its versioned thumbnail; null until it is in the library, or while hidden. */
  thumb_url: string | null;
  quarantined: boolean;
  /** In the library but hidden by the sensitivity filter: no picture, no viewer. */
  hidden: boolean;
  score: number | null;
  width: number | null;
  height: number | null;
};

export type GenRequest = {
  _id: number;
  idx: number;
  state: RequestState;
  seed: number;
  /** Images asked of this request; null when the batch size is unknown. */
  images: number | null;
  error: RequestError | null;
  progress: Progress;
  queued_at: number | null;
  finished_at: number | null;
  /** Seconds ComfyUI spent on it; null until it ends. */
  ran: number | null;
  /** Before it ends: the seconds it should take, from past runs (null with
   * nothing to go on), and how long ComfyUI has been running it. */
  expected?: number | null;
  elapsed?: number | null;
  outputs: Output[];
};

/** What Generate starts a checkpoint on: preset ids and sampling. */
export type ModelDefaults = Partial<{ prefix: string; negative: string }> & Sampling;

/** Each installed model's base model, and the defaults set by the user.
 * `set`: the base model is the user's word, not read from the file. */
export type ModelProfiles = {
  bases: { name: string; parent: string | null; defaults: ModelDefaults }[];
  /** `new`: downloaded lately, nothing made with it yet. */
  checkpoints: { name: string; base: string | null; set: boolean; defaults: ModelDefaults; new?: boolean }[];
  loras: { stem: string; bases: string[]; set: boolean; new?: boolean }[];
};

export type ModelKind = "base" | "checkpoint" | "lora";
/** Null puts one back: the base model to what the file says, a default to
 * the base model's. The texts write a checkpoint's own preset, and make it
 * its default; empty, that goes. */
export type ProfilePatch = { bases?: string[] | null; prefix_text?: string; negative_text?: string } & { [K in keyof ModelDefaults]?: ModelDefaults[K] | null };

/** Images made with a model (`name` as they spell it), and the best to show for it (null: none the
 * sensitivity filter lets through). */
export type ModelCover = { name: string; images: number; thumb_url: string | null };
/** By checkpoint key, LoRA and embedding stem, and workflow id. */
export type ModelCovers = Record<"checkpoints" | "loras" | "embeddings" | "workflows", Record<string, ModelCover>>;

type LoraPick = { name: string; strength: number };

/** A style LoRA in the composer: the pick plus its activation preset (a
 * snapshot of the words, like a prompt preset's). */
export type StyleLora = LoraPick & {
  preset?: { id: string; text: string } | null;
  /** Words of its preset struck for this batch. */
  struck?: string[];
  /** Switched off: kept in the composer, not sent (nor its words). "base":
   * it doesn't work with the checkpoint, and is back on with one it does. */
  off?: boolean | "base";
};

/** The Character block as queued: tag, display label, the tags sent, its LoRA file. */
/** What a character wears in a batch: a saved outfit's id (or "default"),
 * its name, and the tags sent. */
export type OutfitInput = { id: string; name: string; tags: string[] };

export type CharacterInput = {
  tag: string;
  label: string;
  tags: string[];
  lora: LoraPick | null;
  outfit?: OutfitInput | null;
};

/** An outfit tag: its attire group, and whether the tagger can see it. */
export type OutfitTag = { tag: string; group: string | null; checkable: boolean };

/** A saved outfit, or a character's computed Default (`_id` "default"). */
export type Outfit = {
  _id: string;
  name: string;
  /** The character it was made for. */
  character: string;
  shared: boolean;
  tags: OutfitTag[];
  /** Its thumbnail; null when the image is gone from the library. */
  image_id: string | null;
  thumb_url: string | null;
  /** A shared one this character's list leaves out. */
  hidden: boolean;
  batches?: number;
  /** How many characters wore it in those batches. */
  used_by?: number;
  /** A character's list only: the batches that character wore it in. */
  worn?: number;
  /** Default only: the character's images it was read from. */
  images?: number;
  /** Default only: the cover was picked by the user (else computed). */
  cover_picked?: boolean;
  /** Default only: every tag for the editor, computed ones struck or kept,
   * then the user's own. */
  chips?: (OutfitTag & { dropped: boolean; added: boolean })[];
  /** Default only: renamed or its tags changed. */
  edited?: boolean;
  /** A starter outfit (`_id` "starter:<id>"): shipped, worn as it is. */
  starter?: boolean;
  /** Starter only: its category (school, work, ...). */
  category?: string;
};

/** An image that could be an outfit's cover, with the outfit's tags it lacks. */
export type CoverChoice = { image_id: string; thumb_url: string; missing: string[]; of: number };

/** An edit to a character's Default: name, struck computed tags, own tags,
 * cover (null: picked for you); `reset` clears name and tags. */
export type DefaultOutfitPatch = Partial<{
  name: string;
  dropped: string[];
  added: string[];
  image_id: string | null;
  reset: boolean;
}>;

export const DEFAULT_OUTFIT = "default";
/** A Default's name until the user renames it. */
export const DEFAULT_OUTFIT_NAME = "Default";

/** The save dialog's start: the image's attire, then the character's usual. */
export type OutfitPrefill = {
  image_id: string;
  character: string;
  tags: (OutfitTag & { source: "image" | "usual" })[];
};

export type OutfitBody = { name: string; character: string; tags: string[]; shared: boolean; image_id: string | null };

/** A character's computed recipe with the user's edits on top. */
export type Gender = "girl" | "boy" | "other";

/** A character's LoRA for some base models. */
export type CharacterLora = {
  stem: string;
  /** The installed file the stem resolves to; null when not installed. */
  file: string | null;
  strength: number;
  images: number;
  /** Empty: any that no other row is for. */
  bases: string[];
  /** The user's pick, not the library's. */
  edited: boolean;
};
/** `stem` null: none for these, by choice. */
export type LoraRow = CharacterLora | (Omit<CharacterLora, "stem" | "strength"> & { stem: null; strength: null });

export type Recipe = {
  tag: string;
  aliases: string[];
  count: number;
  /** Computed tags (droppable), then the ones the user added. */
  identity: { tag: string; dropped: boolean; added: boolean }[];
  /** The images identity was read from (solo ones when there are enough). */
  identity_images: number;
  /** Set by the user, else from the count tags on their images; null when
   * it can't be told and isn't set. */
  gender: Gender | null;
  /** What their images say, apart from the user's. */
  gender_read: Gender | null;
  gender_set: boolean;
  /** Attire signature tags: the default outfit (shown in phase 4). */
  outfit: string[];
  /** The one of `loras` to go by where no base model says which. */
  lora: CharacterLora | null;
  /** A row for each base model there is a LoRA for, or a no. */
  loras: LoraRow[];
  candidates: { stem: string; file: string | null; images: number; strength: number | null; bases: string[] }[];
};

export type Preset = { _id: string; name: string; kind: "positive" | "negative"; text: string; updated_at: number;
  /** The checkpoint (`ckptKey`) whose own it is. */
  model?: string | null };

/** A style LoRA's activation preset: the words it wants, by LoRA stem. */
export type LoraPreset = { _id: string; stem: string; name: string; text: string; strength: number | null; updated_at: number };

/** A suggested activation word, and where it was found. */
export type LoraWord = { word: string; sources: ("civitai" | "file" | "library")[]; prompts: number };

/** One ordered part of a prompt as queued: free text (role says which layer),
 * the character's tags, or an embedding. */
export type PromptPart = {
  kind: "text" | "character" | "embedding";
  role?: "prefix" | "prompt" | "text" | "preset" | "style";
  label?: string;
  text?: string;
  name?: string;
};

/** The LoRA picked for a base model: a stem or file, "" for none; no
 * strength is its usual one. Null: back to the library's pick. */
export type CharacterLoraPick = { lora: string; strength?: number | null } | null;
/** A recipe edit. `loras` by base model, those that change; "" is any
 * without its own. */
export type RecipePatch = Partial<{ dropped: string[]; added: string[]; loras: Record<string, CharacterLoraPick>; gender: Gender | null }>;

export type BatchInputs = {
  base: string;
  extra: string[];
  negative_base: string;
  negative_extra: string[];
  checkpoint: string | null;
  sampling?: Sampling | null;
  loras: LoraPick[];
  character?: CharacterInput | null;
  /** Every character, in prompt order (`character` is the first). */
  characters?: CharacterInput[] | null;
  /** Layered composer batches: the parts sent and the composer's own state. */
  positive?: PromptPart[] | null;
  negative?: PromptPart[] | null;
  composer?: Record<string, unknown> | null;
  width: number | null;
  height: number | null;
  seed: { mode: "random" | "fixed"; value: number | null };
  count: number;
  per_request: number | null;
  /** The size the user chose for this batch; null when it was the setting. */
  per_request_asked?: number | null;
  positive_text: string;
  negative_text: string;
  test?: boolean;
  /** More seeds: the image it is of, and the batch the first of a chain of
   * them came from. */
  seeds?: { of: string; batch: number } | null;
  /** The image it starts from; `scale` when Hires made it. */
  start?: { of: string; denoise: number; scale?: number } | null;
  /** Carries what a private turn wrote. */
  private?: boolean;
};

export type Batch = {
  _id: number;
  name: string;
  auto_name: boolean;
  generator: { _id: string; name: string | null };
  inputs: BatchInputs;
  created_at: number;
  state: BatchState;
  requests: GenRequest[];
  /** More seeds, a starting image: the one it is of, while there is one to show. */
  original?: Output | null;
  /** The models it waited, or waits, for. */
  downloads?: BatchDownload[];
};

export type BatchSummary = {
  _id: number;
  name: string;
  generator: string | null;
  created_at: number;
  width: number | null;
  height: number | null;
  state: BatchState;
  requests: number;
  failed: number;
  images: number;
  kept: number;
  /** Made, not in the library yet (downloading or waiting for the scan). */
  arriving: number;
  /** Of the kept ones, those the sensitivity filter hides. */
  hidden: number;
  /** Versioned thumbnail URLs of its first images in the library. */
  thumbs: string[];
};

/** A node error from a rejected first request, mapped to the composer field. */
export type NodeError = {
  node: string;
  class_type: string | null;
  type: string | null;
  message: string;
  details: string;
  input: string | null;
  field: "checkpoint" | "sampling" | "lora" | "positive" | "negative" | null;
  lora_name?: string;
  added?: boolean;
};

export type QueueBody = {
  generator_id: string;
  checkpoint: string | null;
  sampling: Sampling;
  loras: LoraPick[];
  characters: CharacterInput[];
  positive: PromptPart[];
  negative: PromptPart[];
  composer: Record<string, unknown>;
  width: number | null;
  height: number | null;
  seed: { mode: "random" | "fixed"; value: number | null };
  count: number;
  per_request: number | null;
  name: string | null;
  start?: StartIn;
};

/** The image a batch starts from. `confirmed`: the user said to send a
 * picture that isn't known to be safe. */
type StartIn = { image_id: string; denoise: number; confirmed?: boolean };

/** What the run-time estimate reads of a queue body. */
export type EstimateBody = Pick<
  QueueBody,
  "generator_id" | "checkpoint" | "sampling" | "width" | "height" | "count" | "per_request" | "start"
>;

/** Thrown by {@link queueBatch} when ComfyUI rejects the first request. */
export class RejectedError extends Error {
  constructor(
    message: string,
    public nodeErrors: NodeError[],
  ) {
    super(message);
  }
}

async function send<T>(path: string, method: string, body?: unknown): Promise<T> {
  const r = await fetch(`${BASE}${path}`, jsonInit(method, body));
  if (r.status === 422) {
    const j = await r.clone().json().catch(() => ({}));
    if (Array.isArray(j.node_errors)) throw new RejectedError(String(j.detail ?? "Rejected"), j.node_errors);
  }
  if (!r.ok) throw await httpError(r);
  return r.json();
}

export { GEN_KEY } from "./generateKeys";
export const STATUS_KEY = [...GEN_KEY, "status"] as const;
export const MODELS_KEY = [...GEN_KEY, "models"] as const;
export const SETTINGS_KEY = [...GEN_KEY, "settings"] as const;
export const GENERATORS_KEY = [...GEN_KEY, "generators"] as const;
export const BATCHES_KEY = [...GEN_KEY, "batches"] as const;
export const batchKey = (id: number) => [...GEN_KEY, "batch", id] as const;
export const PRESETS_KEY = [...GEN_KEY, "presets"] as const;
export const LORA_PRESETS_KEY = [...GEN_KEY, "lora-presets"] as const;
export const STYLES_KEY = [...GEN_KEY, "styles"] as const;
export const PROFILES_KEY = [...GEN_KEY, "profiles"] as const;
export const recipeKey = (tag: string) => [...GEN_KEY, "recipe", tag] as const;
export const OUTFITS_KEY = [...GEN_KEY, "outfits"] as const;
const outfitsKey = (character: string | null) => [...OUTFITS_KEY, "list", character ?? ""] as const;
export const defaultOutfitKey = (character: string) => [...OUTFITS_KEY, "default", character] as const;
export const generatorDiscoverKey = (sourceKey: string | null) => [...GEN_KEY, "discover", sourceKey] as const;
export const generatorSetupKey = (id: string | undefined) => [...GEN_KEY, "setup", id] as const;
export const generatorLatestKey = (id: string | undefined) => [...GEN_KEY, "latest", id] as const;

/** Refresh the queue after a batch changed: the status card, the batch list
 * and, given its id, that batch. */
export function invalidateQueue(qc: QueryClient, batchId?: number): void {
  void qc.invalidateQueries({ queryKey: STATUS_KEY });
  void qc.invalidateQueries({ queryKey: BATCHES_KEY });
  if (batchId !== undefined) void qc.invalidateQueries({ queryKey: batchKey(batchId) });
}

export const getSettings = () => api<ComfySettings>(`${BASE}/comfyui`);
export const putSettings = (patch: Partial<ComfySettings> & { output_path?: string | null }) =>
  send<ComfySettings>("/comfyui", "PUT", patch);
export const testConnection = () => send<ComfyStatus & { ok: boolean }>("/comfyui/test", "POST");
export const refreshModels = () => send<ComfyModels>("/comfyui/refresh", "POST");
export const setLoraChoice = (stem: string, name: string | null) =>
  send<{ ok: boolean }>("/comfyui/lora-choices", "PUT", { stem, name });
export const putProfile = (kind: ModelKind, name: string, patch: ProfilePatch) =>
  send<ModelProfiles>("/comfyui/profiles", "PUT", { kind, name, patch });
export const startTest = (generatorId: string, checkpoint: string | null, downloads: AskedDownload[] = []) =>
  send<{ batch_id: number }>(`/generators/${generatorId}/test`, "POST", { checkpoint, downloads });
export const discoverGenerator = (source: GeneratorSourceIn) =>
  send<GeneratorSetup>("/generators/discover", "POST", source);
export const createGenerator = (body: {
  source: GeneratorSourceIn;
  name: string;
  slots: GeneratorSlots;
  defaults: { base: string; negative: string };
  bases?: string[] | null;
}) => send<Generator>("/generators", "POST", body);
export const putGenerator = (
  id: string,
  patch: Partial<{
    name: string;
    slots: GeneratorSlots;
    defaults: { base: string; negative: string };
    /** The base models it runs; empty any, null as its checkpoint says. */
    bases: string[] | null;
    /** Move to a newer version of the workflow: its library image. */
    source: { image_id: string };
  }>,
) => send<Generator>(`/generators/${encodeURIComponent(id)}`, "PUT", patch);
export const deleteGenerator = (id: string) =>
  send<{ ok: boolean }>(`/generators/${encodeURIComponent(id)}`, "DELETE");
export const getGeneratorSetup = (id: string, signal?: AbortSignal, image?: string | null) =>
  api<GeneratorSetup>(
    `${BASE}/generators/${encodeURIComponent(id)}/setup${image ? `?image=${encodeURIComponent(image)}` : ""}`,
    { signal },
  );

export type NewerVersion = { image_id: string; workflow_sig: string; versions: number };
export const getGeneratorLatest = (id: string, signal?: AbortSignal) =>
  api<{ newer: NewerVersion | null }>(`${BASE}/generators/${encodeURIComponent(id)}/latest`, { signal });
export const putRecipe = (tag: string, patch: RecipePatch) =>
  send<Recipe>(`/recipes/${encodeURIComponent(tag)}`, "PUT", patch);
export const fetchDefaultOutfit = (character: string, signal?: AbortSignal) =>
  api<Outfit>(`${BASE}/outfits/default?character=${encodeURIComponent(character)}`, { signal });
export const fetchOutfitPrefill = (image: string, character: string, signal?: AbortSignal) =>
  api<OutfitPrefill>(
    `${BASE}/outfits/prefill?image=${encodeURIComponent(image)}&character=${encodeURIComponent(character)}`,
    { signal },
  );
export const putDefaultOutfit = (character: string, patch: DefaultOutfitPatch) =>
  send<Outfit>(`/outfits/default?character=${encodeURIComponent(character)}`, "PUT", patch);
/** Attire group and tagger check for tags added by hand. */
export const fetchOutfitTagInfo = (tags: readonly string[]) =>
  api<OutfitTag[]>(`${BASE}/outfits/tag-info?${tags.map((t) => `tags=${encodeURIComponent(t)}`).join("&")}`);
export const createOutfit = (body: OutfitBody) => send<Outfit>("/outfits", "POST", body);
export const updateOutfit = (id: string, patch: Partial<OutfitBody>) =>
  send<Outfit>(`/outfits/${encodeURIComponent(id)}`, "PUT", patch);
export const deleteOutfit = (id: string) => send<{ ok: boolean }>(`/outfits/${encodeURIComponent(id)}`, "DELETE");
export const hideOutfit = (id: string, character: string, hidden: boolean) =>
  send<{ ok: boolean }>(`/outfits/${encodeURIComponent(id)}/hidden`, "PUT", { character, hidden });
export const createPreset = (p: Pick<Preset, "name" | "kind" | "text">) => send<Preset>("/presets", "POST", p);
export const updatePreset = (id: string, p: Partial<Pick<Preset, "name" | "text">>) =>
  send<Preset>(`/presets/${encodeURIComponent(id)}`, "PUT", p);
export const deletePreset = (id: string) => send<{ ok: boolean }>(`/presets/${encodeURIComponent(id)}`, "DELETE");
export const createLoraPreset = (p: { lora: string; name: string; text: string; strength: number | null }) =>
  send<LoraPreset>("/lora-presets", "POST", p);
export const updateLoraPreset = (id: string, p: Partial<Pick<LoraPreset, "name" | "text" | "strength">>) =>
  send<LoraPreset>(`/lora-presets/${encodeURIComponent(id)}`, "PUT", p);
export const deleteLoraPreset = (id: string) =>
  send<{ ok: boolean }>(`/lora-presets/${encodeURIComponent(id)}`, "DELETE");
export const queueBatch = (body: QueueBody & { private: boolean; downloads?: AskedDownload[] }) => send<Batch>("/batches", "POST", body);
/** How long a batch would take if queued now, from past runs. */
export const estimateBatch = (body: EstimateBody, signal?: AbortSignal) =>
  apiJson<NewEstimate>(`${BASE}/estimate`, "POST", body, { signal });
export const renameBatch = (id: number, name: string) => send<Batch>(`/batches/${id}`, "PATCH", { name });
/** Queue again. A batch marked private stays it; `secret` says so of one the
 * conversations here know to be. */
export const requeueBatch = (id: number, secret: boolean, confirmed = false) =>
  send<Batch>(`/batches/${id}/requeue`, "POST", { private: secret, confirmed });
/** More images exactly as this one was made, each on a new seed. `secret`
 * and `confirmed` as `requeueBatch`'s. */
export const moreSeeds = (imageId: string, count: number, secret: boolean, confirmed = false) =>
  send<Batch>("/more-seeds", "POST", { image_id: imageId, count, private: secret, confirmed });
/** What Hires of an image can run on: the workflow to start on first. None:
 * no workflow here takes an image of its base model. */
export type HiresWorkflow = {
  _id: string;
  name: string;
  /** Of the image's base model and able to take its recipe: it may run unasked. */
  suits: boolean;
  picks_checkpoint: boolean;
  /** What it may run, and the one it starts on; null: the user's to pick. */
  checkpoints: string[];
  checkpoint: string | null;
};
export type HiresOptions = {
  base: string | null;
  checkpoint: string | null;
  /** Where the prompt is from; null: it has none. */
  prompt_from: "image" | "ai_tags" | null;
  /** What can draw it larger, those that suit it first. */
  workflows: HiresWorkflow[];
  width: number;
  height: number;
  max_scale: number;
};
export const hiresKey = (imageId: string) => [...GENERATORS_KEY, "hires", imageId] as const;
export const fetchHires = (imageId: string, signal?: AbortSignal) =>
  api<HiresOptions>(`${BASE}/hires/${encodeURIComponent(imageId)}`, { signal });
/** The image drawn again larger. A 409 asks for the user's word (`askToSend`). */
export const makeHires = (body: {
  image_id: string;
  scale: number;
  denoise: number;
  generator_id: string;
  checkpoint: string | null;
  private: boolean;
  confirmed: boolean;
}) => send<Batch>("/hires", "POST", body);
/** Null when the batch never ran: it is deleted rather than kept cancelled. */
export const cancelBatch = (id: number) => send<Batch | null>(`/batches/${id}/cancel`, "POST");
export const cancelRequest = (batchId: number, requestId: number) =>
  send<Batch>(`/batches/${batchId}/requests/${requestId}/cancel`, "POST");
export const retryRequest = (batchId: number, requestId: number, single = false) =>
  send<Batch>(`/batches/${batchId}/requests/${requestId}/retry`, "POST", { single });
export const retryFailed = (batchId: number) => send<Batch>(`/batches/${batchId}/retry-failed`, "POST");
/** Removes a batch's failed requests for good; null when that emptied it,
 * so it was deleted. */
export const clearFailed = (batchId: number) => send<Batch | null>(`/batches/${batchId}/clear-failed`, "POST");

/** Connection, global busy and the queue card; fast while anything runs. */
export function useComfyStatus() {
  return useQuery({
    queryKey: STATUS_KEY,
    queryFn: ({ signal }) => api<ComfyStatus>(`${BASE}/status`, { signal }),
    refetchInterval: (q) => (q.state.data?.active.length ? 1000 : 5000),
    // Generation goes on with Moiré in another window: keep up, so its
    // images and times are current on coming back.
    refetchIntervalInBackground: true,
    staleTime: 0,
  });
}

export function useComfySettings() {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: ({ signal }) => api<ComfySettings>(`${BASE}/comfyui`, { signal }) });
}

/** Connecting and disconnecting ComfyUI, for the screens that offer it. `connect`
 * saves `patch` (when given), then tests; both refresh everything generate
 * shows. Each screen keeps its own progress and feedback. */
export function useConnectComfy() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: GEN_KEY });
  return {
    connect: async (patch: Partial<ComfySettings> | null) => {
      try {
        const saved = patch ? await putSettings(patch) : null;
        if (saved) qc.setQueryData(SETTINGS_KEY, saved);
        return { saved, result: await testConnection() };
      } finally {
        void refresh();
      }
    },
    disconnect: async () => {
      try {
        const saved = await putSettings({ address: "" });
        qc.setQueryData(SETTINGS_KEY, saved);
        return saved;
      } finally {
        void refresh();
      }
    },
  };
}

export function useComfyModels() {
  return useQuery({
    queryKey: MODELS_KEY,
    queryFn: ({ signal }) => api<ComfyModels>(`${BASE}/comfyui/models`, { signal }),
  });
}

export function useModelProfiles() {
  return useQuery({
    queryKey: PROFILES_KEY,
    queryFn: ({ signal }) => api<ModelProfiles>(`${BASE}/comfyui/profiles`, { signal }),
    staleTime: 60_000,
  });
}

/** What the library knows of one checkpoint or LoRA
 * (services/generate/model_pages.py). */
export type ModelPageData = {
  key: string;
  /** As its images spell it; null when it has none. */
  name: string | null;
  images: number;
  prompts: number;
  first: number | null;
  last: number | null;
  scored: { count: number; average: number | null };
  /** What sets its prompts apart: shares of them, and of the rest's. */
  tags: { tag: string; prompts: number; share: number; rest: number }[];
  characters: { tag: string; prompts: number }[];
  /** None for a checkpoint; `strength`: a LoRA's with each. */
  checkpoints: { key: string; name: string; count: number; strength: number | null; scored: { count: number; average: number | null } }[];
  loras: { name: string; count: number; strength: number | null }[];
  strength: { usual: number; values: { value: number; count: number; scored: { count: number; average: number | null } }[] } | null;
  /** An embedding's images by the prompt it is in; null for the rest. */
  sides: { positive: number; negative: number } | null;
  /** The samplings used most, each on `count` of `of` images. */
  settings: { of: number; rows: { sampler: string | null; steps: number; cfg: number | null; count: number; scored: { count: number; average: number | null } }[] } | null;
  months: { month: string; count: number }[];
  embeddings: { name: string; count: number }[];
  workflows: { sig: string; generator: string | null; count: number }[];
  findings: { workflow: string; setting: "cfg" | "steps" | "sampler" | "checkpoint"; value: number | string | { sampler: string; scheduler: string } | null; at: number }[];
};

/** `kind` null: not known yet. */
export function useModelPage(kind: ModelPageKind | null, name: string) {
  return useQuery({
    enabled: !!kind,
    queryKey: [...GEN_KEY, "model", kind, name],
    queryFn: ({ signal }) => api<ModelPageData>(`${BASE}/comfyui/models/${kind}?${new URLSearchParams({ name })}`, { signal }),
  });
}

export function useModelCovers() {
  return useQuery({
    queryKey: [...GEN_KEY, "covers"],
    queryFn: ({ signal }) => api<ModelCovers>(`${BASE}/comfyui/covers`, { signal }),
  });
}

/** The built-in, then custom Generators; polls while a test run is going. */
export function useGenerators({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: GENERATORS_KEY,
    enabled,
    queryFn: ({ signal }) => api<Generator[]>(`${BASE}/generators`, { signal }),
    // Fast while a test runs, slower while its image waits for the scan.
    refetchInterval: (q) => {
      const states = (q.state.data ?? []).map(testState);
      return states.includes("running") ? 1000 : states.includes("waiting") ? 3000 : false;
    },
  });
}

/** What the viewer knows about an image before Remix is clicked
 * (`GET /generate/remix/{id}`). */
export type RemixInfo = {
  image_id: string;
  source: string;
  /** The image's ComfyUI workflow; null for A1111 and images without one. */
  workflow: { family: string | null; family_name: string | null; file_name: string | null; workflow_sig: string | null } | null;
  seed: number | null;
  /** A Moiré output: the batch and request it came from. */
  batch: {
    id: number;
    name: string;
    auto_name: boolean;
    generator_id: string;
    inputs: BatchInputs;
    seed: number | null;
    images: number | null;
    index: number;
  } | null;
  /** A private batch made it, whether or not one still lists it. */
  private?: boolean;
};

/** What Remix starts the composer from (`?full=1`). */
export type RemixDoc = RemixInfo & {
  /** The prompt without the characters' names and identity tags. */
  prompt: string;
  /** Where the prompt came from: the image's own, or its AI tags when the
   * file had none. */
  prompt_from: "image" | "ai_tags";
  negative: string;
  /** Characters with a recipe, page keys in prompt order. */
  characters: string[];
  /** The size the base sampler ran at (not an upscaled output's). */
  width: number | null;
  height: number | null;
  sampling: Sampling;
  /** The image's checkpoint when ComfyUI has it. */
  checkpoint: string | null;
  loras: (LoraPick & { installed: boolean })[];
};

export const remixKey = (imageId: string, full = false) => [...GEN_KEY, "remix", imageId, full] as const;

const remixUrl = (imageId: string, full: boolean) =>
  `${BASE}/remix/${encodeURIComponent(imageId)}${full ? "?full=1" : ""}`;

/** The viewer's light read: the workflow and batch, nothing heavier. */
export function useRemix(imageId: string, enabled = true) {
  return useQuery({
    queryKey: remixKey(imageId),
    queryFn: ({ signal }) => api<RemixInfo>(remixUrl(imageId, false), { signal }),
    enabled,
    staleTime: 30_000,
  });
}

/** The full read, when Remix is clicked. */
export const fetchRemix = (imageId: string) => api<RemixDoc>(remixUrl(imageId, true));

export const presetsQuery = queryOptions({ queryKey: PRESETS_KEY, queryFn: ({ signal }) => api<Preset[]>(`${BASE}/presets`, { signal }) });
export function usePresets() {
  return useQuery(presetsQuery);
}

/** What makes an image look the way it does, whatever it is of. A null
 * negative or sampling is one the style leaves alone. */
export type StyleBody = {
  name: string;
  checkpoint: string;
  loras: LoraPick[];
  /** Prompt text, where a prefix goes. */
  words: string;
  negative: string | null;
  sampling: Sampling | null;
  /** The image it was saved from. */
  cover: string | null;
  /** The workflow it ran on, for a draft whose own can't. */
  workflow: string | null;
};
export type Style = StyleBody & {
  _id: string;
  /** Library images made in it; its cover is the best of them when it has none. */
  images: number;
  thumb_url: string | null;
  /** Where its texts hold words the sensitivity filter hides, as an image's. */
  hidden_spans: { words: number[][]; negative: number[][] };
};
/** An image's prompt words in the order written: whether each is taken for
 * its style's, and in how many of the `prompts` of the same models it is. */
export type StyleWords = {
  prompts: number;
  sampling: Sampling;
  words: { term: string; weight: number; style: boolean; seen: number }[];
};
export function useStyles() {
  return useQuery({ queryKey: STYLES_KEY, queryFn: ({ signal }) => api<Style[]>(`${BASE}/styles`, { signal }) });
}
export function useStyleWords(image: string | undefined) {
  return useQuery({
    queryKey: [...GEN_KEY, "style-words", image],
    queryFn: ({ signal }) => api<StyleWords>(`${BASE}/style-words?image_id=${encodeURIComponent(image!)}`, { signal }),
    enabled: !!image,
  });
}
/** A style just saved into the list, ahead of its next read. */
export const keepStyle = (qc: QueryClient, s: Style) =>
  qc.setQueryData<Style[]>(STYLES_KEY, (all) => all && (all.some((x) => x._id === s._id) ? all.map((x) => (x._id === s._id ? s : x)) : [...all, s]));
export const createStyle = (s: StyleBody) => send<Style>("/styles", "POST", s);
export const updateStyle = (id: string, s: Partial<StyleBody>) => send<Style>(`/styles/${encodeURIComponent(id)}`, "PUT", s);
/** One just deleted, back as it was. */
export const restoreStyle = (id: string) => send<Style>(`/styles/${encodeURIComponent(id)}/restore`, "POST");
export const deleteStyle = (id: string) => send<{ ok: boolean }>(`/styles/${encodeURIComponent(id)}`, "DELETE");

/** The prefix and negative usually used with a checkpoint (Moiré's batches,
 * then the library's images for the negative), to fill an empty layer on
 * asking. None: no clear habit. */
export interface UsualLayers {
  prefix: PresetRef;
  negative: { preset: PresetRef; text: string } | null;
}

export function useUsualLayers(checkpoint: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...GEN_KEY, "usual", checkpoint ?? ""],
    queryFn: ({ signal }) => api<UsualLayers>(`${BASE}/usual?checkpoint=${encodeURIComponent(checkpoint ?? "")}`, { signal }),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Every character the AI tagger knows by name, in the library or not. */
export function useCharacterNames() {
  return useQuery({
    queryKey: [...GEN_KEY, "character-names"],
    queryFn: ({ signal }) => api<string[]>(`${BASE}/character-names`, { signal }),
    staleTime: Infinity,
  });
}

/** A character the prompt may be of: it names them, or has their look. */
export type CharacterGuess = {
  tag: string;
  by: "name" | "look";
  /** What their Character block says instead of the prompt. */
  words: string[];
};

/** Who to offer for `prompt` besides those `picked`, asked once typing
 * pauses; the last answer stays up meanwhile. */
export function useCharacterGuess(prompt: string, picked: readonly string[], enabled: boolean): CharacterGuess[] {
  const asked = useDebouncedValue(prompt, 400).trim();
  const { data } = useQuery({
    queryKey: [...GEN_KEY, "character-guess", asked, picked],
    queryFn: ({ signal }) => apiJson<CharacterGuess[]>(`${BASE}/character-guess`, "POST", { prompt: asked, picked }, { signal }),
    enabled: enabled && !!asked,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  if (!enabled || !prompt.trim()) return [];
  return (data ?? []).filter((g) => !picked.includes(g.tag) && (g.by === "name" || !picked.length));
}

/** A prompt from elsewhere split into the characters it names and the rest. */
export const splitPrompt = (prompt: string) =>
  apiJson<{ characters: string[]; prompt: string }>(`${BASE}/prompt-characters`, "POST", { prompt });

export const loraPresetsQuery = queryOptions({
  queryKey: LORA_PRESETS_KEY,
  queryFn: ({ signal }) => api<LoraPreset[]>(`${BASE}/lora-presets`, { signal }),
});
export const useLoraPresets = () => useQuery(loraPresetsQuery);

/** Suggested words for a LoRA file. `describe` keeps the training tags that
 * describe (purple hair), which a style preset leaves out as too common. */
export function useLoraWords(name: string | null, { describe = false } = {}) {
  return useQuery({
    queryKey: [...GEN_KEY, "lora-words", name ?? "", describe],
    queryFn: ({ signal }) =>
      api<LoraWord[]>(`${BASE}/lora-words?name=${encodeURIComponent(name!)}${describe ? "&describe=1" : ""}`, { signal }),
    enabled: !!name,
    // Short: an answer given while ComfyUI was down lacks the file's words.
    // The server keeps the slow parts itself.
    staleTime: 30_000,
  });
}

/** A character's recipe. No retry once the server says there is no such
 * character: asking again would only keep the page waiting. */
const recipeQuery = (tag: string) => ({
  queryKey: recipeKey(tag),
  queryFn: ({ signal }: { signal: AbortSignal }) => api<Recipe>(`${BASE}/recipes/${encodeURIComponent(tag)}`, { signal }),
  retry: retryUnlessNotFound,
});

/** A recipe query that has given up: no recipe, an error, and not asking
 * again right now. Pure. */
export const recipeStuck = (q: { data: unknown; isError: boolean; fetchStatus: string }): boolean =>
  q.data === undefined && q.isError && q.fetchStatus === "idle";

export function useRecipe(tag: string | null) {
  return useQuery({ ...recipeQuery(tag ?? ""), enabled: !!tag });
}

/** Every saved outfit, or one character's list (own and shared). */
const fetchOutfits = (character: string | null, signal?: AbortSignal) =>
  api<Outfit[]>(`${BASE}/outfits${character ? `?character=${encodeURIComponent(character)}` : ""}`, { signal });

export const outfitsQuery = (character: string | null = null) => ({
  queryKey: outfitsKey(character),
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchOutfits(character, signal),
  staleTime: 30_000,
});

export function useOutfits(character: string | null = null) {
  return useQuery(outfitsQuery(character));
}

/** The starter outfits; for `character`, a cover is their own image wearing
 * it where they have one. */
const starterOutfitsQuery = (character: string | null = null) => ({
  queryKey: [...OUTFITS_KEY, "starters", character ?? ""] as const,
  queryFn: ({ signal }: { signal?: AbortSignal }) =>
    api<Outfit[]>(`${BASE}/outfits/starters${character ? `?character=${encodeURIComponent(character)}` : ""}`, { signal }),
  staleTime: 5 * 60_000,
});

export function useStarterOutfits(character: string | null = null, enabled = true) {
  return useQuery({ ...starterOutfitsQuery(character), enabled });
}

/** Images `character` wears `outfit` in ("default": their usual clothes),
 * for picking its cover. */
export function useCoverChoices(character: string, outfit: string, tags?: readonly string[]) {
  // An outfit not saved yet ("") is matched by the tags it has so far.
  const q = tags ? tags.map((t) => `&tags=${encodeURIComponent(t)}`).join("") : `&outfit=${encodeURIComponent(outfit)}`;
  return useQuery({
    queryKey: [...OUTFITS_KEY, "covers", character, outfit, tags ?? null],
    queryFn: ({ signal }) =>
      api<CoverChoice[]>(`${BASE}/outfits/covers?character=${encodeURIComponent(character)}${q}`, { signal }),
    placeholderData: (prev) => prev,
  });
}

/** An outfit an image wears: how many of its checked tags it carries, and
 * whether the image is its thumbnail. */
export type WornOutfit = Outfit & { carried: number; of: number; thumbnail: boolean };

/** The outfits `imageId` wears, for the characters in it: covers first, then
 * the most carried. */
export function useWornOutfits(imageId: string, characters: readonly string[], tags: ReadonlySet<string>) {
  const q = characters.map((c) => `&characters=${encodeURIComponent(c)}`).join("");
  return useQuery({
    // The image's tags in the key: an edit to them asks again.
    queryKey: [...OUTFITS_KEY, "worn", imageId, characters, [...tags].sort().join(",")],
    queryFn: ({ signal }) => api<WornOutfit[]>(`${BASE}/outfits/worn?image=${encodeURIComponent(imageId)}${q}`, { signal }),
    enabled: characters.length > 0,
    staleTime: 30_000,
  });
}

/** A character's computed Default outfit. */
export const defaultOutfitQuery = (character: string) => ({
  queryKey: defaultOutfitKey(character),
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchDefaultOutfit(character, signal),
  staleTime: 5 * 60_000,
});

export function useDefaultOutfit(character: string | null) {
  return useQuery({ ...defaultOutfitQuery(character ?? ""), enabled: !!character });
}

/** Several characters' recipes, in order (undefined while one loads or when
 * it can't), and those that can't: no such character (`missing`), or the
 * request failed (`failed`). */
export function useRecipes(tags: readonly string[]): {
  recipes: (Recipe | undefined)[];
  missing: string[];
  failed: string[];
} {
  const qs = useQueries({ queries: tags.map(recipeQuery) });
  // Asked again after an error (a refetch) is loading, not stuck.
  const stuck = (notFound: boolean) =>
    tags.filter((_, i) => recipeStuck(qs[i]) && isNotFound(qs[i].error) === notFound);
  return { recipes: qs.map((q) => q.data), missing: stuck(true), failed: stuck(false) };
}

export function useBatches(limit = 50) {
  return useQuery({
    queryKey: [...BATCHES_KEY, limit],
    queryFn: ({ signal }) => api<BatchSummary[]>(`${BASE}/batches?limit=${limit}`, { signal }),
    // A new limit is a new key: keep showing the last list until it loads.
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.some((b) => b.state === "running" || b.arriving > 0) ? 2000 : false),
    refetchIntervalInBackground: true,
  });
}

/** True while some output still waits for the download or library scan. */
function waitingForScan(b: Batch): boolean {
  return b.requests.some((q) => q.outputs.some((o) => o.arriving));
}

const batchQuery = (id: number) => ({
  queryKey: batchKey(id),
  queryFn: ({ signal }: { signal: AbortSignal }) => api<Batch>(`${BASE}/batches/${id}`, { signal }),
});

/** Several batches, in order (undefined while one loads). Reads the cache
 * `useBatch` keeps polled; on its own it does not poll. */
export function useBatchList(ids: readonly number[]): (Batch | undefined)[] {
  return useQueries({ queries: ids.map(batchQuery) }).map((q) => q.data);
}

/** A batch done changing: not running, its images all scanned in. */
export const batchSettled = (b: Batch) => batchInterval(b) === false;

function batchInterval(b?: Batch) {
  if (!b) return false;
  if (b.state === "running" || b.state === "paused") return 1000;
  return waitingForScan(b) ? 2000 : false;
}

/** A batch polled while it runs or its images are still being scanned,
 * in a hidden tab too. */
const liveBatchQuery = (id: number) => ({
  ...batchQuery(id),
  refetchInterval: (q: { state: { data?: Batch } }) => batchInterval(q.state.data),
  refetchIntervalInBackground: true,
});

/** Conversation's batches, each polled like `useBatch`. */
export function useConversationBatches(ids: number[]) {
  return useQueries({ queries: ids.map(liveBatchQuery) });
}

/** One batch, live. */
export function useBatch(id: number) {
  return useQuery(liveBatchQuery(id));
}

