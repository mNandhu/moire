import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { readLocalPref, writeLocalPref } from "@/lib/localPref";
import { usePresets, useModelProfiles, type Generator, type ModelDefaults } from "../lib/generate";
import { baseOf, defaultsOf, fits, followDefaults, samplingDefaults, switchCheckpoint, type Book } from "../lib/baseModels";
import { FOLLOWED } from "../lib/generateDraft";
import type { GenerateForm } from "../lib/generateForm";

/** What the workflow and its checkpoint come to: the base model in use, the
 * checkpoints the workflow runs, and the sampling the checkpoint starts on. */
export function useModelBook(gen: Generator | undefined, checkpoint: string | null) {
  const { data: profiles, isError } = useModelProfiles();
  const { data: presets, isError: noPresets } = usePresets();
  const own = gen?.sampling;
  const book: Book = useMemo(() => ({ profiles, presets, own }), [profiles, presets, own]);
  // The one the workflow loads itself, where it isn't Moiré's to set.
  const used = !gen || gen.slots.checkpoint ? checkpoint : gen.fixed.checkpoint;
  const defaults = useMemo(() => samplingDefaults(defaultsOf(used, profiles), own), [used, profiles, own]);
  const fitting = useCallback((names: readonly string[]) => names.filter((n) => fits(gen?.bases, baseOf(n, profiles), profiles)), [gen, profiles]);
  return { book, base: baseOf(used, profiles), sampling: defaults, fitting, ready: (!!profiles || isError) && (!!presets || noPresets) };
}

/** Picks another checkpoint, its defaults and LoRAs along with it. */
export function usePickCheckpoint(gen: Generator | undefined, setForm: Dispatch<SetStateAction<GenerateForm>>) {
  const { book } = useModelBook(gen, null);
  return useCallback((name: string) => setForm((f) => switchCheckpoint(f, name, book)), [book, setForm]);
}

type Followed = { checkpoint: string | null; defaults: ModelDefaults };

function followed(): Followed | null {
  try {
    const v = JSON.parse(readLocalPref(FOLLOWED) ?? "null");
    return v && typeof v === "object" && v.defaults && typeof v.defaults === "object" ? v : null;
  } catch {
    return null;
  }
}

/** Keeps the draft with its checkpoint's defaults when those are edited, here
 * or on the Models page since the draft was last open. A draft on another
 * checkpoint than last time, one just put in its place and a remix (made to
 * repeat an image) keep their own settings. */
export function useFollowDefaults(checkpoint: string | null, book: Book, setQuietly: (change: (f: GenerateForm) => GenerateForm) => void) {
  const { profiles, presets, own } = book;
  const last = useRef<Followed | null>(null);
  const latest = useRef(book);
  latest.current = book;
  // The workflow's own sampling too: without it none of theirs could land.
  const now = profiles && presets && own ? JSON.stringify(defaultsOf(checkpoint, profiles)) : null;
  useEffect(() => {
    if (now == null || !checkpoint) return;
    const after = JSON.parse(now) as ModelDefaults;
    const was = last.current ?? followed();
    last.current = { checkpoint, defaults: after };
    writeLocalPref(FOLLOWED, JSON.stringify(last.current));
    if (was?.checkpoint === checkpoint && JSON.stringify(was.defaults) !== now) {
      setQuietly((f) => f.remix || f.from ? f : followDefaults(f, was.defaults, after, latest.current));
    }
  }, [now, checkpoint, setQuietly]);
}
