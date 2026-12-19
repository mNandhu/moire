import { appendTag, promptTerms, removeTerms, replaceName } from "@/features/generate/lib/prompt/promptOutline";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";

export type Change = { before: string; after: string };

export function editContext(current: string, layers: BoardLayer[]) {
  const tags = promptTerms(current).filter((t) => t.kind === "tag" && !t.inEdit).map((t) => t.name);
  return {
    current,
    tags,
    layers: layers.map((l) => l.label + ": " + (l.text ?? l.tags?.filter((t) => !t.dropped).map((t) => t.tag).join(", "))).join("\n"),
  };
}

export function applyChanges(current: string, changes: Change[]) {
  let result = current;
  const removals = new Set<string>();
  for (const { before, after } of changes) {
    if (!before) continue;
    if (!after) {
      removals.add(before);
      continue;
    }
    const term = promptTerms(result).find((t) => t.kind === "tag" && !t.inEdit && t.name === before);
    if (term) result = replaceName(result, term, after);
  }
  if (removals.size) {
    result = removeTerms(result, promptTerms(result).filter((t) => t.kind === "tag" && !t.inEdit && removals.has(t.name)));
  }
  for (const { before, after } of changes) {
    if (!before && after) result = appendTag(result, after);
  }
  return result;
}
