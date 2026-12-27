import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiJson } from "@/lib/api";
import { readLocalPref, writeLocalPref } from "@/lib/localPref";
import type { ModelKind } from "./modelNames";

/** The user's own names for models, and the files renamed since: old key to
 * the stem it has now (services/generate/model_renames.py). */
export type ModelNames = {
  names: { kind: ModelKind; key: string; label: string }[];
  renamed: { kind: ModelKind; key: string; stem: string }[];
  /** Files being renamed to the user's name for them, and those that
   * couldn't be (services/generate/file_renames.py). */
  renaming?: { kind: ModelKind; key: string; state: "pending" | "queued" | "running" | "failed" | "cancelled"; error: string | null }[];
};

export const MODEL_NAMES_KEY = ["model-names"] as const;
const PATH = "/api/v1/generate/comfyui/names";
const LAST = "moire.models.names";

function last(): ModelNames | undefined {
  try {
    const v = JSON.parse(readLocalPref(LAST) ?? "null");
    return v && Array.isArray(v.names) && Array.isArray(v.renamed) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Kept in the browser too: a name the user replaced never shows while the
 * list loads. */
export function useModelNames() {
  return useQuery<ModelNames>({
    queryKey: MODEL_NAMES_KEY,
    queryFn: async ({ signal }) => {
      const got = await api<ModelNames>(PATH, { signal });
      writeLocalPref(LAST, JSON.stringify(got));
      return got;
    },
    placeholderData: () => last(),
    staleTime: 60_000,
  });
}

/** Null: back to the name it has. */
export function useSetModelName(kind: ModelKind, name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (label: string | null) => apiJson<ModelNames>(PATH, "PUT", { kind, name, label }),
    onSuccess: (got) => {
      writeLocalPref(LAST, JSON.stringify(got));
      qc.setQueryData(MODEL_NAMES_KEY, got);
    },
  });
}
