/**
 * The Character block from a recipe: what it writes into the prompt and which
 * LoRA it sends. Recipe edits (drops, LoRA, strength) are stored server-side;
 * Generate's strikes are the draft's, for one batch; the batch records the
 * block as sent.
 */
import type { CharacterInput, Recipe } from "./generate";

/** The character tag, then the identity tags the user kept, less any
 * struck for this batch (`off`). */
export function characterTags(r: Recipe, off: readonly string[] = []): string[] {
  return [r.tag, ...r.identity.filter((c) => !c.dropped && !off.includes(c.tag)).map((c) => c.tag)];
}

/** The Character block for the queue body. A LoRA that isn't installed is
 * left out (the block shows it as not installed). `lora`: the one for the
 * checkpoint, where the character has several (`loraFor`). */
export function characterInput(r: Recipe, label: string, off: readonly string[] = [], lora: Recipe["lora"] = r.lora): CharacterInput {
  return {
    tag: r.tag,
    label,
    tags: characterTags(r, off),
    lora: lora?.file ? { name: lora.file, strength: lora.strength } : null,
  };
}

/** The dropped list after toggling one computed identity tag. */
export function toggleDropped(r: Recipe, tag: string): string[] {
  const dropped = new Set(r.identity.filter((c) => c.dropped).map((c) => c.tag));
  if (dropped.has(tag)) dropped.delete(tag);
  else dropped.add(tag);
  return [...dropped].sort();
}

/** Identity tags struck for this batch after toggling `tag`. Pure. */
export function toggleOff(off: readonly string[] | undefined, tag: string): string[] {
  const now = off ?? [];
  return now.includes(tag) ? now.filter((t) => t !== tag) : [...now, tag];
}

/** Identity tags struck for this batch after striking each of `tags`. Pure. */
export function strikeOff(off: readonly string[] | undefined, tags: readonly string[]): string[] {
  return [...new Set([...(off ?? []), ...tags])];
}

/** Identity tags struck after bringing each of `tags` back. Pure. */
export function restoreOff(off: readonly string[] | undefined, tags: readonly string[]): string[] {
  return (off ?? []).filter((t) => !tags.includes(t));
}
