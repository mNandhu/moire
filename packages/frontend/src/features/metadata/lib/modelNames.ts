/** File name without folder or extension, as LoRAs show in the library. Mirrors
 *  the backend's `model_stem` (services/metadata/model_names.py); where a model object
 *  from the models endpoint is at hand, its `stem` field is the same value. */
export function stemOf(name: string): string {
  const base = name.trim().split(/[\\/]/).pop() ?? name;
  return base.replace(/\.(safetensors|ckpt|pt|pth|bin)$/i, "").trim();
}

/** A file's name as it is shown: without the `civitai_<id>_` CivitAI's node
 * pack saves it under. Never a key. */
export const shownName = (name: string): string => stemOf(name).replace(/^civitai_\d+_(?=.)/i, "");

/** What tells one checkpoint from another, whatever folder or file type it is
 *  loaded from. Mirrors the backend's `strengths.ckpt_key`; both read
 *  `tests/fixtures/mirrored/checkpoint_keys.json`. */
export function ckptKey(name: string | null | undefined): string {
  let key = (name ?? "").split(/[\\/]/).pop()!.trim().toLowerCase();
  while (/.\.(safetensors|ckpt|pth|pt|bin|gguf|sft)$/.test(key)) key = key.replace(/\.[^.]+$/, "");
  return key;
}
