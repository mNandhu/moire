import { ckptKey } from "@/features/metadata/lib/modelNames";
import { useSyncExternalStore } from "react";
import type { ModelProfiles, ProfilePatch } from "./generate";

/** What was changed on a model's page and not saved yet. `file`: which of
 * several files a LoRA is. */
export type ProfileDraft = ProfilePatch & { file?: string };
type Kind = "checkpoint" | "lora" | "workflow";
type Key = `${Kind}:${string}`;

/** What a model's draft is kept under. */
export const draftKey = (kind: Kind, name: string): Key => `${kind}:${kind === "checkpoint" ? ckptKey(name) : name}`;

// Kept for as long as the app is open: leaving a page doesn't lose its edits.
let drafts: ReadonlyMap<Key, ProfileDraft> = new Map();
const listeners = new Set<() => void>();

const warn = (e: BeforeUnloadEvent) => e.preventDefault();

export function setDraft(key: Key, draft: ProfileDraft | null) {
  const next = new Map(drafts);
  if (draft) next.set(key, draft);
  else next.delete(key);
  drafts = next;
  window.removeEventListener("beforeunload", warn);
  if ([...next.values()].some(isChanged)) window.addEventListener("beforeunload", warn);
  listeners.forEach((l) => l());
}

/** Every model being edited, by kind and key. */
export const useDrafts = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => drafts);

export const isChanged = (d: ProfileDraft | undefined): boolean => !!d && Object.keys(d).length > 0;

type Saved = ModelProfiles["checkpoints"][number] | Pick<ModelProfiles["loras"][number], "bases" | "set">;

/** `draft` with `patch`, less what comes to what is saved already;
 * undefined takes a change back. Pure. */
export function changeDraft(draft: ProfileDraft, patch: ProfileDraft, saved: Saved | undefined, file?: string): ProfileDraft {
  const own = saved && ("bases" in saved ? saved.bases : saved.base ? [saved.base] : []);
  const defaults = saved && "defaults" in saved ? saved.defaults : {};
  const same = ([k, v]: [string, unknown]) => {
    if (v === undefined) return true;
    if (k.endsWith("_text")) return false;
    if (k === "file") return v === file;
    if (k !== "bases") return v === (defaults[k as keyof typeof defaults] ?? null);
    const bases = v as string[] | null;
    return bases?.length ? !!saved?.set && [...bases].sort().join() === [...(own ?? [])].sort().join() : !saved?.set;
  };
  return Object.fromEntries(Object.entries({ ...draft, ...patch }).filter((e) => !same(e)));
}
