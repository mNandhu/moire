import { useMemo } from "react";
import { savedVersion } from "@/features/metadata/lib/modelNames";
import { useCivitaiOn, useVersions, type VersionInfo } from "../lib/civitai";

/** Of these files, those picked on CivitAI and not installed: what each one
 * is, by file (null until CivitAI says). None while CivitAI is off. */
export function usePicked(files: readonly string[], installed: readonly string[] | undefined): ReadonlyMap<string, VersionInfo | null> {
  const on = useCivitaiOn();
  const key = JSON.stringify(on && installed ? files.filter((f) => savedVersion(f) && !installed.includes(f)) : []);
  const missing = useMemo(() => JSON.parse(key) as string[], [key]);
  const { data } = useVersions(missing.map((f) => savedVersion(f)!));
  return useMemo(() => new Map(missing.map((f) => [f, data?.[String(savedVersion(f))] ?? null])), [missing, data]);
}
