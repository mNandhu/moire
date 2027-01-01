import type { Generator } from "@/features/generate/lib/generate";

/** The set-up workflow made from this version (``sig``) or, failing that,
 * from any version of this family. */
export function generatorFor(
  generators: readonly Generator[] | undefined,
  { sig, family }: { sig?: string | null; family?: string | null },
): Generator | undefined {
  const fromImage = (generators ?? []).filter((g) => g.source?.kind === "image");
  const src = (g: Generator) => (g.source?.kind === "image" ? g.source : null);
  return (
    (sig ? fromImage.find((g) => src(g)?.workflow_sig === sig) : undefined) ??
    (family ? fromImage.find((g) => src(g)?.family === family) : undefined)
  );
}
