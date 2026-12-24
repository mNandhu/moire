import { useMemo } from "react";
import { useGenerators } from "@/features/generate/lib/generate";
import { useSignatures } from "@/features/metadata/lib/rules";
import { groupWorkflows } from "@/features/metadata/lib/workflows";
import { tagWorkflows, type TagDetail, type TagWorkflow } from "@/features/tags/lib/tagBrowse";

const SHOWN = 5;
const NONE: TagWorkflow[] = [];

/** The workflows a tag's images were made with most, named. None until the
 * names are in, so no chip shows under a stand-in first. */
export function useTagWorkflows(rows: TagDetail["workflows"] | undefined): TagWorkflow[] {
  const { data: signatures, isPending: signaturesPending } = useSignatures();
  const { data: generators, isPending: generatorsPending } = useGenerators();
  const pending = signaturesPending || generatorsPending;
  return useMemo(
    () => (rows && !pending ? tagWorkflows(rows, groupWorkflows(signatures ?? []), generators).slice(0, SHOWN) : NONE),
    [rows, pending, signatures, generators],
  );
}
