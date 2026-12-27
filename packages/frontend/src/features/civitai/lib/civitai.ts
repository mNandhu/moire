// CivitAI as the server hands it on: its models, one of them, the images made
// with a version, and which versions the installed files are.

import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, apiJson, ApiError, retryUnlessNotFound } from "@/lib/api";
import { PROFILES_KEY } from "@/features/generate/lib/generate";
import type { ImageRecipe } from "@/features/generate/lib/composerEdits";

export type CivitaiKind = "checkpoint" | "lora" | "embedding";
export type CivitaiStats = { downloads: number; likes: number; comments: number };
export type CivitaiCreator = { name: string; image: string | null };
type CivitaiPicture = { url: string; thumb: string; width: number | null; height: number | null; blurhash?: string | null };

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

type ModelLink = { kind: CivitaiKind; key: string; version_id: number; model_id: number; model_name: string; version_name: string; by: "name" | "hash" | "user" };
type Links = { links: ModelLink[]; matching: boolean };

const BASE = "/api/v1/civitai";
const KEY = ["civitai"] as const;
export const CIVITAI_KEY = [...KEY, "settings"] as const;
const LINKS_KEY = [...KEY, "links"] as const;
/** CivitAI's own answers: they change slowly, and the server keeps them too. */
const FRESH = 5 * 60_000;

/** Tried again only where that may help: not after "no such model", nor
 * while CivitAI limits how much is asked. */
const retry = (n: number, e: unknown) => n < 1 && retryUnlessNotFound(n, e) && !(e instanceof ApiError && e.status === 429);

type CivitaiSettings = { enabled: boolean; has_key?: boolean };
export const putCivitai = (enabled: boolean) => apiJson<CivitaiSettings>(BASE, "PUT", { enabled });

/** Empty: none. */
export const putCivitaiKey = (key: string) => apiJson<CivitaiSettings>(`${BASE}/key`, "PUT", { key });

export function useCivitaiSettings() {
  return useQuery({ queryKey: CIVITAI_KEY, queryFn: ({ signal }) => api<CivitaiSettings>(BASE, { signal }), staleTime: FRESH }).data;
}

/** Whether CivitAI is turned on; undefined until known. */
export const useCivitaiOn = (): boolean | undefined => useCivitaiSettings()?.enabled;

export type CatalogueSort = "downloads" | "rating" | "newest";
export type CatalogueQuery = { kind: CivitaiKind; base: string | null; q: string; sort: CatalogueSort };
type Page<T> = { items: T[]; cursor: string | null };

const search = (o: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(Object.entries(o).flatMap(([k, v]) => (v == null || v === "" ? [] : [[k, String(v)]])));

export function useCatalogue(query: CatalogueQuery, enabled: boolean) {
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

export function useCivitaiImages(version: number | undefined, sort: ImageSort) {
  return useInfiniteQuery({
    enabled: !!version,
    queryKey: [...KEY, "images", version, sort],
    queryFn: ({ pageParam, signal }) => api<Page<CivitaiImage>>(`${BASE}/images?${search({ version, sort, cursor: pageParam })}`, { signal }),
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
  return { on: !!on, links: on ? query.data?.links : undefined };
}

/** What shows which models are installed, or of which base model. */
const afterLinking = (qc: ReturnType<typeof useQueryClient>) => Promise.all([
  qc.invalidateQueries({ queryKey: PROFILES_KEY }),
  ...["models", "model", "versions"].map((k) => qc.invalidateQueries({ queryKey: [...KEY, k] })),
]);

/** Which version a file is: by id, by a pasted address, or none. */
export function useSaveLink() {
  const qc = useQueryClient();
  return async (kind: CivitaiKind, name: string, to: { version_id?: number; url?: string }) => {
    qc.setQueryData(LINKS_KEY, await apiJson<Links>(`${BASE}/links`, "PUT", { kind, name, ...to }));
    await afterLinking(qc);
  };
}

/** Tells Moiré of a version picked for Generate before it is installed: the
 * profiles know it by the name it will have. */
export function usePickVersion() {
  const qc = useQueryClient();
  return async (version_id: number) => {
    qc.setQueryData(LINKS_KEY, await apiJson<Links>(`${BASE}/picks`, "POST", { version_id }));
    await qc.refetchQueries({ queryKey: PROFILES_KEY });
  };
}

/** What Generate starts from to make an image like this one. */
export function useImageRecipe() {
  const qc = useQueryClient();
  return async (image: CivitaiImage, version: number): Promise<ImageRecipe> => {
    const { prompt, negative, width, height, settings, resources } = image;
    const recipe = await apiJson<ImageRecipe>(`${BASE}/recipe`, "POST", { prompt, negative, width, height, settings, resources, version });
    await Promise.all([qc.refetchQueries({ queryKey: PROFILES_KEY }), qc.invalidateQueries({ queryKey: LINKS_KEY })]);
    return recipe;
  };
}

export const civitaiHref = (model: number, version?: number) => `/models/civitai/${model}${version ? `?version=${version}` : ""}`;
/** The catalogue of one kind of model. */
/** Kept with a model's page opened from the list: the list as it was. */
export type FromList = { list: string };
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
