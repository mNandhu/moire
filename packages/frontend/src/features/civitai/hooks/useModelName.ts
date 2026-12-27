import { useMemo } from "react";
import { ckptKey, shownName, stemOf } from "@/features/metadata/lib/modelNames";
import { useLinks, type CivitaiKind } from "../lib/civitai";

/** An installed file's name as shown. One CivitAI's node pack saved goes by
 * its model and version there; one the user named keeps that name. */
export function useModelName(): (kind: CivitaiKind, file: string) => string {
  const { links } = useLinks();
  return useMemo(() => {
    const saved = new Map((links ?? []).filter((l) => l.by === "name").map((l) => [`${l.kind}:${l.key}`, `${l.model_name} ${l.version_name}`.trim()]));
    return (kind, file) => saved.get(`${kind}:${kind === "checkpoint" ? ckptKey(file) : stemOf(file)}`) ?? shownName(file);
  }, [links]);
}
