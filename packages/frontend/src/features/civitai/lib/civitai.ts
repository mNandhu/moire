// CivitAI as the server hands it on: its models, one of them, the images made
// with a version, and which versions the installed files are.

import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { api, apiJson, ApiError, retryUnlessNotFound } from "@/lib/api";
import { LORA_PRESETS_KEY, PROFILES_KEY } from "@/features/generate/lib/generate";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import type { ImageRecipe } from "@/features/generate/lib/composerEdits";

export type CivitaiKind = "checkpoint" | "lora" | "embedding";
export type CivitaiStats = { downloads: number; likes: number; comments: number };
export type CivitaiCreator = { name: string; image: string | null };
type CivitaiPicture = { id: number | null; url: string; thumb: string; width: number | null; height: number | null; blurhash?: string | null };

export type CivitaiTile = {
  id: number;
  kind: CivitaiKind;
  name: string;
  creator: CivitaiCreator | null;
  stats: CivitaiStats;
  cover: CivitaiPicture | null;
  size: number | null;
  /** The newest version of it that is installed. */
  have: string | null;
};

/** A piece of a description: text, or an element the page builds itself. */
export type RichNode = string | { tag: string; href?: string; children: RichNode[] };

export type CivitaiVersion = {
  id: number;
  name: string;
  base: string | null;
  published: string | null;
  stats: CivitaiStats;
  size: number | null;
  /** Until then only who paid for it can download it. */
  early_until: string | null;
  words: string[];
  description: RichNode[];
  images: CivitaiPicture[];
  /** The installed file it is. */
  file: string | null;
  /** The file it will be once downloaded. */
  save_as: string | null;
};

export type CivitaiModel = {
  id: number;
  kind: CivitaiKind | null;
  name: string;
  creator: CivitaiCreator | null;
  stats: CivitaiStats;
  description: RichNode[];
  versions: CivitaiVersion[];
  url: string;
};

export type CivitaiResource = { kind: CivitaiKind | null; version_id: number | null; name: string | null; weight: number | null };

export type CivitaiImage = CivitaiPicture & {
  id: number;
  by: string | null;
  likes: number;
  hearts: number;
  prompt: string | null;
  negative: string | null;
  hidden_spans: { prompt: number[][]; negative: number[][] };
  settings: { sampler: string | null; steps: number | null; cfg: number | null; seed: number | null; size: [number, number] | null };
  resources: CivitaiResource[];
  page: string;
};

export type VersionInfo = {
  model_id: number;
  kind: CivitaiKind | null;
  name: string;
  version: string;
  size: number | null;
  thumb: string | null;
  file: string | null;
};

type ModelLink = { kind: CivitaiKind; key: string; version_id: number; model_id: number; model_name: string; version_name: string; by: "name" | "hash" | "guess" | "user" };
/** `unmatched`: looked for by name, without one to be sure of. */
type Links = { links: ModelLink[]; unmatched: { kind: CivitaiKind; key: string }[]; matching: boolean };

const BASE = "/api/v1/civitai";
const KEY = ["civitai"] as const;
export const CIVITAI_KEY = [...KEY, "settings"] as const;
const LINKS_KEY = [...KEY, "links"] as const;
/** CivitAI's own answers: they change slowly, and the server keeps them too. */
const FRESH = 5 * 60_000;

/** Tried again only where that may help: not after "no such model", nor
 * while CivitAI limits how much is asked. */
const retry = (n: number, e: unknown) => n < 1 && retryUnlessNotFound(n, e) && !(e instanceof ApiError && e.status === 429);

/** `guess`: whether models are looked for by their files' names. */
type CivitaiSettings = { enabled: boolean; guess?: boolean; has_key?: boolean };
export const putCivitai = (change: { enabled?: boolean; guess?: boolean }) => apiJson<CivitaiSettings>(BASE, "PUT", change);

/** Empty: none. */
export const putCivitaiKey = (key: string) => apiJson<CivitaiSettings>(`${BASE}/key`, "PUT", { key });

export function useCivitaiSettings() {
  return useQuery({ queryKey: CIVITAI_KEY, queryFn: ({ signal }) => api<CivitaiSettings>(BASE, { signal }), staleTime: FRESH }).data;
}

/** Whether CivitAI is turned on; undefined until known. */
export const useCivitaiOn = (): boolean | undefined => useCivitaiSettings()?.enabled;

/** What a model is for or looks like, by CivitAI's own tags. */
export const CATEGORIES: Record<CivitaiKind, { value: string; label: string }[]> = {
  lora: [
    { value: "style", label: "Styles" },
    { value: "character", label: "Characters" },
    { value: "clothing", label: "Clothing" },
    { value: "poses", label: "Poses" },
    { value: "background", label: "Backgrounds" },
    { value: "concept", label: "Concepts" },
    { value: "action", label: "Actions" },
    { value: "objects", label: "Objects" },
    { value: "vehicle", label: "Vehicles" },
    { value: "buildings", label: "Buildings" },
    { value: "animal", label: "Animals" },
    { value: "tool", label: "Tools" },
  ],
  checkpoint: [
    { value: "anime", label: "Anime" },
    { value: "illustration", label: "Illustration" },
    { value: "semi-realistic", label: "Semi-realistic" },
    { value: "photorealistic", label: "Photorealistic" },
    { value: "3d", label: "3D" },
    { value: "base model", label: "Base models" },
  ],
  embedding: [
    { value: "style", label: "Styles" },
    { value: "character", label: "Characters" },
    { value: "concept", label: "Concepts" },
    { value: "tool", label: "Tools" },
  ],
};
/** Since when it is counted. */
type Period = "day" | "week" | "month" | "year";
export const PERIODS: { value: Period; label: string }[] = [
  { value: "day", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
  { value: "year", label: "This year" },
];
type Made = "trained" | "merge";
export const MADE: { value: Made; label: string }[] = [{ value: "trained", label: "Trained" }, { value: "merge", label: "Merged" }];
type Format = "safetensors" | "pickle" | "gguf";
export const FORMATS: { value: Format; label: string }[] = [
  { value: "safetensors", label: "SafeTensors" },
  { value: "pickle", label: "Pickle (.ckpt, .pt)" },
  { value: "gguf", label: "GGUF" },
];
type Hide = "installed" | "early";
export const HIDES: { value: Hide; label: string }[] = [{ value: "installed", label: "Hide installed" }, { value: "early", label: "Hide early access" }];
export type CatalogueSort = "match" | "downloads" | "rating" | "liked" | "collected" | "discussed" | "newest" | "oldest";
/** `base`: any of these, all when empty. `by`: one maker's. */
export type CatalogueQuery = { kind: CivitaiKind; base: string[]; q: string; sort: CatalogueSort; tag?: string; period?: Period; made?: Made; format?: Format; by?: string; hide?: Hide[] };
/** "match": how well it fits the words looked for. */
export const SORTS: { value: CatalogueSort; label: string }[] = [
  { value: "match", label: "Best match" },
  { value: "downloads", label: "Most downloaded" },
  { value: "rating", label: "Highest rated" },
  { value: "liked", label: "Most liked" },
  { value: "collected", label: "Most collected" },
  { value: "discussed", label: "Most discussed" },
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];
type Page<T> = { items: T[]; cursor: string | null };

const search = (o: Record<string, string | number | null | undefined | readonly string[]>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v == null || v === "" ? [] : Array.isArray(v) ? v.map((x: string) => [k, x]) : [[k, String(v)]])));

function useCatalogue(query: CatalogueQuery, enabled: boolean) {
  return useInfiniteQuery({
    enabled,
    queryKey: [...KEY, "models", query],
    queryFn: ({ pageParam, signal }) => api<Page<CivitaiTile>>(`${BASE}/models?${search({ ...query, cursor: pageParam })}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.cursor,
    staleTime: FRESH,
    // Every page scrolled through, for as long as a model or two is read.
    gcTime: 30 * 60_000,
    retry,
  });
}

/** The catalogue's models so far, each once: pages can overlap when figures
 * move between them. */
export function useCatalogueList(asked: CatalogueQuery, enabled: boolean) {
  const query = useCatalogue(asked, enabled);
  const items = useMemo(() => [...new Map((query.data?.pages ?? []).flatMap((p) => p.items).map((m) => [m.id, m])).values()], [query.data]);
  return { query, items };
}

/** Words and models to complete a search with; the last ones until the next
 * are here. */
export function useSuggestions(asked: { kind: CivitaiKind; base: string[]; q: string }, enabled: boolean) {
  return useQuery({
    enabled: enabled && !!asked.q,
    queryKey: [...KEY, "suggest", asked],
    queryFn: ({ signal }) => api<{ words: string[]; models: CivitaiTile[] }>(`${BASE}/suggest?${search(asked)}`, { signal }),
    staleTime: FRESH,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useCivitaiModel(id: number, enabled = true) {
  return useQuery({
    enabled: enabled && id > 0,
    queryKey: [...KEY, "model", id],
    queryFn: ({ signal }) => api<CivitaiModel>(`${BASE}/models/${id}`, { signal }),
    staleTime: FRESH,
    retry,
  });
}

export type ImageSort = "reactions" | "newest";

/** `by`: one maker's alone (null: not known yet, so not asked). */
export function useCivitaiImages(version: number, sort: ImageSort, by?: string | null) {
  return useInfiniteQuery({
    enabled: by !== null,
    queryKey: [...KEY, "images", version, sort, by],
    queryFn: ({ pageParam, signal }) => api<Page<CivitaiImage>>(`${BASE}/images?${search({ version, sort, by, cursor: pageParam })}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.cursor,
    staleTime: FRESH,
    retry,
  });
}

/** What the versions an image names by id are, by that id. */
export function useVersions(ids: readonly number[]) {
  return useQuery({
    enabled: ids.length > 0,
    queryKey: [...KEY, "versions", ids],
    queryFn: ({ signal }) => api<Record<string, VersionInfo>>(`${BASE}/versions?${new URLSearchParams(ids.map((i) => ["ids", String(i)]))}`, { signal }),
    staleTime: FRESH,
    placeholderData: keepPreviousData,
    retry,
  });
}

/** The installed files CivitAI knows. Asked again while the server is still
 * matching them; base models may be known better once it is done. */
export function useLinks() {
  const on = useCivitaiOn();
  const qc = useQueryClient();
  const query = useQuery({
    enabled: !!on,
    queryKey: LINKS_KEY,
    queryFn: ({ signal }) => api<Links>(`${BASE}/links`, { signal }),
    refetchInterval: (q) => (q.state.data?.matching ? 2000 : false),
    staleTime: 60_000,
  });
  const matching = !!query.data?.matching;
  const was = useRef(matching);
  useEffect(() => {
    if (was.current && !matching) void afterLinking(qc);
    was.current = matching;
  }, [matching, qc]);
  return { on: !!on, links: on ? query.data?.links : undefined, unmatched: on ? query.data?.unmatched : undefined };
}

/** What shows which models are installed, or of which base model, and the
 * presets a LoRA starts with. */
const afterLinking = (qc: ReturnType<typeof useQueryClient>) => Promise.all([
  qc.invalidateQueries({ queryKey: LORA_PRESETS_KEY }),
  qc.invalidateQueries({ queryKey: PROFILES_KEY }),
  ...["models", "model", "versions"].map((k) => qc.invalidateQueries({ queryKey: [...KEY, k] })),
]);

/** Which version a file is, or none. */
export function useSaveLink() {
  const qc = useQueryClient();
  return async (kind: CivitaiKind, name: string, to: { version_id?: number }) => {
    qc.setQueryData(LINKS_KEY, await apiJson<Links>(`${BASE}/links`, "PUT", { kind, name, ...to }));
    await afterLinking(qc);
  };
}

/** Links a file to the version saved under just its name; false when there
 * isn't one to be sure of. */
export function useFindLink() {
  const qc = useQueryClient();
  return async (kind: CivitaiKind, name: string) => {
    const { found, ...links } = await apiJson<Links & { found: boolean }>(`${BASE}/links/find`, "POST", { kind, name });
    qc.setQueryData(LINKS_KEY, links);
    if (found) await afterLinking(qc);
    return found;
  };
}

const isOf = (kind: CivitaiKind, file: string | undefined) => {
  const key = file && (kind === "checkpoint" ? ckptKey(file) : stemOf(file));
  return (l: { kind: CivitaiKind; key: string }) => l.kind === kind && l.key === key;
};

/** Whether a file was looked for by its name in vain. */
export const useUnmatched = (kind: CivitaiKind, file: string) => !!useLinks().unmatched?.some(isOf(kind, file));

/** The version an installed file is, if CivitAI is on and knows it. */
export function useLinkOf(kind: CivitaiKind, file: string | undefined): ModelLink | undefined {
  return useLinks().links?.find(isOf(kind, file));
}

/** Tells Moiré of a version picked for Generate before it is installed: the
 * profiles know it by the name it will have. */
export function usePickVersion() {
  const qc = useQueryClient();
  return async (version_id: number) => {
    qc.setQueryData(LINKS_KEY, await apiJson<Links>(`${BASE}/picks`, "POST", { version_id }));
    // A LoRA's presets may be just made, of its trigger words.
    await Promise.all([qc.refetchQueries({ queryKey: PROFILES_KEY }), qc.invalidateQueries({ queryKey: LORA_PRESETS_KEY })]);
  };
}

/** What Generate starts from to make an image like this one. */
export function useImageRecipe() {
  const qc = useQueryClient();
  return async (image: CivitaiImage, version: number): Promise<ImageRecipe> => {
    const { prompt, negative, width, height, settings, resources } = image;
    const recipe = await apiJson<ImageRecipe>(`${BASE}/recipe`, "POST", { prompt, negative, width, height, settings, resources, version });
    await Promise.all([qc.refetchQueries({ queryKey: PROFILES_KEY }), qc.invalidateQueries({ queryKey: LINKS_KEY }), qc.invalidateQueries({ queryKey: LORA_PRESETS_KEY })]);
    return recipe;
  };
}

/** An installed file, by the name its link goes by. */
export type LinkTarget = { kind: CivitaiKind; file: string };
const linkText = ({ kind, file }: LinkTarget) => `${kind}:${file}`;
/** Read back from an address. */
export function linkTarget(text: string | null): LinkTarget | null {
  const [, kind, file] = text?.match(/^(checkpoint|lora|embedding):(.+)$/) ?? [];
  return file ? { kind: kind as CivitaiKind, file } : null;
}

/** `link`: the file one is being looked for. */
export function civitaiHref(model: number, version?: number, link?: LinkTarget | null): string {
  const asked = search({ version, link: link && linkText(link) }).toString();
  return `/models/civitai/${model}${asked && `?${asked}`}`;
}
/** The model, and version if it says, a pasted CivitAI address or URN
 * (`urn:air:sdxl:lora:civitai:12@34`) leads to. */
export function civitaiAddress(text: string): { model: number; version?: number } | null {
  const [, model, version] = text.match(/civitai\.(?:com|red|green)\/models\/(\d+)(?:[^\s]*[?&]modelVersionId=(\d+))?/i)
    ?? text.match(/urn:air:[^\s:]+:[^\s:]+:civitai:(\d+)(?:@(\d+))?/i) ?? [];
  return model ? { model: Number(model), ...(version ? { version: Number(version) } : {}) } : null;
}
/** The version a pasted download address is of. */
export const downloadAddress = (text: string): number | null => Number(text.match(/civitai\.(?:com|red|green)\/api\/download\/models\/(\d+)/i)?.[1]) || null;
/** Its model, which that address doesn't say. */
export async function modelOf(version: number): Promise<number> {
  const model = (await api<Record<string, VersionInfo>>(`${BASE}/versions?ids=${version}`))[version]?.model_id;
  if (!model) throw new Error("CivitAI no longer has this model");
  return model;
}
/** The catalogue, to say which of its versions a file is: whatever its base
 * model, starting from the words of its name. */
export const linkingHref = (target: LinkTarget, name: string) =>
  `/models?${search({ from: "civitai", tab: target.kind === "checkpoint" ? null : `${target.kind}s`, base: "all", q: searchWords(name), link: linkText(target) })}`;
/** Kept with a model's page opened from the list: the list as it was.
 * `direct`: the page wasn't opened from it, so Back in the history isn't it. */
export type FromList = { list: string; direct?: boolean };
/** Every model of one maker, of a kind. */
export const makerHref = (kind: CivitaiKind, by: string) => `${catalogueHref(kind)}&${search({ base: "all", by, view: "all" })}`;
/** The catalogue of one kind of model. */
export const catalogueHref = (kind: CivitaiKind) => `/models?${new URLSearchParams({ from: "civitai", ...(kind === "checkpoint" ? {} : { tab: `${kind}s` }) })}`;

/** 1676273 as "1.7M", 96040 as "96K", 2157 as "2.2K". */
export function short(n: number): string {
  const at = (v: number, unit: string) => `${v < 10 ? String(Math.round(v * 10) / 10) : Math.round(v)}${unit}`;
  if (n >= 999_500) return at(n / 1e6, "M");
  return n >= 1000 ? at(n / 1000, "K") : String(n);
}

/** A name to look for on CivitAI from a file's: its words, without the
 * version and format its maker put at the end. */
export function searchWords(stem: string): string {
  const words = stem.replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_.-]+/).filter(Boolean);
  const kept = words.filter((w) => !/^(v?\d+\w?|fp\d+|bf16|pruned|safetensors|vae|baked)$/i.test(w));
  return (kept.length ? kept : words).slice(0, 4).join(" ");
}
