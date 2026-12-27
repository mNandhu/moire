import { useMemo } from "react";
import { useModelNames } from "@/features/metadata/lib/modelNamesApi";
import { modelKey, shownName, type ModelKind, type NameOf } from "@/features/metadata/lib/modelNames";
import { useLinks } from "../lib/civitai";

/** Case aside: a recipe's diff names LoRAs in lower case. */
const keyOf = (kind: ModelKind, key: string) => `${kind}:${key.toLowerCase()}`;

/** A model file's name without the user's own: CivitAI's for one its node
 * pack saved, else the file's. */
export function useOriginalName(): NameOf {
  const { links } = useLinks();
  return useMemo(() => {
    const names = new Map((links ?? []).filter((l) => l.by === "name").map((l) => [keyOf(l.kind, l.key), `${l.model_name} ${l.version_name}`.trim()]));
    return (kind, file) => names.get(keyOf(kind, modelKey(kind, file))) ?? shownName(file);
  }, [links]);
}

/** A model file's name as shown: the user's own, else its original one. */
export function useModelName(): NameOf {
  const original = useOriginalName();
  const { data } = useModelNames();
  return useMemo(() => {
    const names = new Map((data?.names ?? []).map((n) => [keyOf(n.kind, n.key), n.label]));
    return (kind, file) => names.get(keyOf(kind, modelKey(kind, file))) ?? original(kind, file);
  }, [original, data]);
}
