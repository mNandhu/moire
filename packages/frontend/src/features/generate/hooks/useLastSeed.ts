import { useCallback } from "react";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useBatchList, type Batch } from "@/features/generate/lib/generate";
import { lastSeedOf } from "@/features/generate/lib/batches";

type Last = { batch: number; seed: number };

/** The seed of the last image Generate made, kept across a reload (and once
 * its batch is deleted), and how to note a batch just queued. */
export function useLastSeed(): [number | null, (b: Batch) => void] {
  const [last, setLast] = useLocalPref<Last | null>("moire.generate.lastSeed", null);
  const [batch] = useBatchList(last ? [last.batch] : []);
  const note = useCallback((b: Batch) => {
    const seed = lastSeedOf(b);
    if (seed != null) setLast({ batch: b._id, seed });
  }, [setLast]);
  return [(batch && lastSeedOf(batch)) ?? last?.seed ?? null, note];
}
