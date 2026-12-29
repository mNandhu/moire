/**
 * Every Danbooru alias in a prompt swapped for its tag in one go
 * (`eyes_closed` is `closed_eyes`), as the board's swap does one at a time: only
 * the name changes (weight, emphasis and grouping stay). An alias whose tag is
 * already in is a repeated tag: left to Clean up (promptCleanup). Pure.
 */
import { plural } from "@/lib/format";
import { promptTerms, replaceName } from "./promptOutline";
import { aliasOf, repeatedTerms, type Places } from "./promptCleanup";
import type { PromptChange } from "./promptChange";
import { formatTag } from "@/features/tags/lib/tags";

export type AliasSwap = { text: string; changes: PromptChange[] };

export function swapAliases(text: string, places: Places | undefined): AliasSwap {
  if (!places) return { text, changes: [] };
  const { drop, respell } = repeatedTerms(text, places);
  const repeats = new Set([...drop, ...respell].map((t) => t.start));
  const hits = promptTerms(text).filter((t) => t.kind === "tag" && aliasOf(t.name, places) && !repeats.has(t.start));
  // From the end, so the offsets before each one still hold.
  let out = text;
  for (const t of [...hits].reverse()) out = replaceName(out, t, aliasOf(t.name, places)!);
  return { text: out, changes: hits.map((t) => ({ from: text.slice(t.nameStart, t.nameEnd), to: formatTag(aliasOf(t.name, places)!) })) };
}

/** What the button does, in a few words; null when there is nothing to do. */
export function aliasSwapWords({ changes: { length: n } }: Pick<AliasSwap, "changes">): string | null {
  return n ? `Swap ${plural(n, "alias", "aliases")} for ${n === 1 ? "its tag" : "their tags"}` : null;
}
