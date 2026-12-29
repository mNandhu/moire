/**
 * Writes to a tag's or a character's own state: its pinned cover and cover
 * focus, and the character settings the user decides. Per-image writes live
 * in features/images/lib/imageMutations.ts.
 */

import { apiJson } from "@/lib/api";
import type { CharacterPatch } from "@/features/characters/lib/character";

const send = <T>(method: string, url: string, body?: unknown) => apiJson<T>(url, method, body);

const characterUrl = (tag: string) => `/api/v1/tags/character?${new URLSearchParams({ tag })}`;

/** Pin a tag's cover. Keyed by the tag's name, so it shows for every source.
 * A character's avatar takes its framing on the new image with it (`focus`,
 * as the page's); without one the old framing goes. */
export function setTagThumbnail(tag: string, imageId: string, focus?: readonly number[] | null): Promise<unknown> {
  return send("POST", `/api/v1/tags/thumbnail/${encodeURIComponent(tag)}`, {
    image_id: imageId,
    ...(focus ? { focus } : {}),
  });
}

/** Unpin a tag's cover; its mosaic goes back to picking images itself. */
export function clearTagThumbnail(tag: string): Promise<unknown> {
  return send("DELETE", `/api/v1/tags/thumbnail/${encodeURIComponent(tag)}`);
}

/** Centre a plain tag's cover on a point (0..1); null puts it back. */
export function setTagFocus(tag: string, focus: readonly number[] | null): Promise<unknown> {
  return send("PUT", `/api/v1/tags/focus?${new URLSearchParams({ tag })}`, {
    focus_x: focus ? focus[0] : "",
    focus_y: focus ? focus[1] : "",
  });
}

/** Set what the user decides for a character (any of its names); "" clears. */
export function updateCharacter(tag: string, patch: CharacterPatch): Promise<unknown> {
  return send("PATCH", characterUrl(tag), patch);
}

/** Make a character by hand; returns its stored settings (with its tag).
 * `also`: other character tags that are theirs, merged into it. */
export function createCharacter(body: { tag: string; name?: string; series?: string; color?: string; also?: string[] }) {
  return send<{ tag: string }>("POST", "/api/v1/tags/characters", body);
}

/** Make a picture the tagger read (`ImageTagResult.picture`) a character's
 * avatar while they have no image. */
export function setCharacterPicture(tag: string, picture: string): Promise<unknown> {
  return send("PUT", `/api/v1/tags/character/picture?${new URLSearchParams({ tag })}`, { picture });
}

/** Forget a character made by hand (only while no image has it). */
export function deleteCharacter(tag: string): Promise<unknown> {
  return send("DELETE", characterUrl(tag));
}

export type CharacterMerge = { from: string; into: string; images: number };

/** Merge a character's page into another's: its names become the other's
 * aliases, so every image goes along and no tag is rewritten. A dry run only
 * counts. */
export function mergeCharacter(tag: string, into: string, dryRun = false): Promise<CharacterMerge> {
  return send<CharacterMerge>("POST", `/api/v1/tags/characters/merge${dryRun ? "?dry_run=true" : ""}`, { tag, into });
}

/** Turn a merge round: `tag`'s page, merged into another, becomes the main
 * one and the other is merged into it. */
export function makeMainCharacter(tag: string): Promise<CharacterMerge> {
  return send<CharacterMerge>("POST", "/api/v1/tags/characters/make-main", { tag });
}

/** Undo merging `tag`'s page: it is its own page again. */
export function unmergeCharacter(tag: string): Promise<{ tag: string; into: string }> {
  return send("POST", "/api/v1/tags/characters/unmerge", { tag });
}
