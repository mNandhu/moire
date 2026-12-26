import { useCallback, useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { errorText } from "@/lib/api";
import { useToast } from "@/components/ui/Toasts";
import { GEN_KEY, GENERATORS_KEY, PROFILES_KEY, presetsQuery, putProfile, type ModelKind, type ModelProfiles, type ProfilePatch } from "../lib/generate";
import { withPatch } from "../lib/baseModels";

/** How long a change waits for the next, so a run of clicks is one save. */
const SAVE_MS = 400;

/** Changes one model's profile: shown at once, saved a moment later or on
 * leaving. */
export function useProfileEdit(kind: ModelKind, name: string) {
  const qc = useQueryClient();
  const { push } = useToast();
  const waiting = useRef<{ patch: ProfilePatch; timer: number } | null>(null);
  const flush = useCallback(() => {
    const w = waiting.current;
    if (!w) return;
    window.clearTimeout(w.timer);
    waiting.current = null;
    void save(qc, kind, name, w.patch, (e) => push(`Not saved: ${errorText(e)}`, "error"));
  }, [qc, kind, name, push]);
  useEffect(() => flush, [flush]);
  return useCallback((patch: ProfilePatch) => {
    // A read under way would put the old values back.
    void qc.cancelQueries({ queryKey: PROFILES_KEY });
    qc.setQueryData<ModelProfiles>(PROFILES_KEY, (p) => p && withPatch(p, kind, name, patch));
    if (waiting.current) window.clearTimeout(waiting.current.timer);
    waiting.current = { patch: { ...waiting.current?.patch, ...patch }, timer: window.setTimeout(flush, SAVE_MS) };
  }, [qc, kind, name, flush]);
}

/** Saves run one after another; only the last one's answer is kept. */
let tail: Promise<unknown> = Promise.resolve();
let count = 0;

async function save(qc: QueryClient, kind: ModelKind, name: string, patch: ProfilePatch, failed: (e: unknown) => void) {
  const n = ++count;
  const put = tail.then(() => putProfile(kind, name, patch));
  tail = put.catch(() => {});
  try {
    const answer = await put;
    // Before the profile that points at it.
    if (patch.prefix_text !== undefined || patch.negative_text !== undefined) await qc.fetchQuery({ ...presetsQuery, staleTime: 0 }).catch(() => {});
    if (n === count) qc.setQueryData(PROFILES_KEY, answer);
    if ("bases" in patch) {
      // What a workflow runs, and which LoRA a character has for which.
      void qc.invalidateQueries({ queryKey: GENERATORS_KEY });
      void qc.invalidateQueries({ queryKey: [...GEN_KEY, "recipe"] });
    }
  } catch (e) {
    void qc.invalidateQueries({ queryKey: PROFILES_KEY });
    failed(e);
  }
}

/** Saves a page's draft of a profile. Whether it was saved: a failed one
 * says so and stays with the page. */
export function useSaveProfile(kind: ModelKind, name: string) {
  const qc = useQueryClient();
  const { push } = useToast();
  return async (patch: ProfilePatch): Promise<boolean> => {
    let ok = true;
    await save(qc, kind, name, patch, (e) => {
      ok = false;
      push(`Not saved: ${errorText(e)}`, "error");
    });
    return ok;
  };
}
