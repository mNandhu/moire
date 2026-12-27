/** File name without folder or extension, as LoRAs show in the library. Mirrors
 *  the backend's `model_stem` (services/metadata/model_names.py); where a model object
 *  from the models endpoint is at hand, its `stem` field is the same value. */
export function stemOf(name: string): string {
  const base = name.trim().split(/[\\/]/).pop() ?? name;
  return base.replace(/\.(safetensors|ckpt|pt|pth|bin)$/i, "").trim();
}

/** A name without the `civitai_<id>_` CivitAI's node pack saves it under.
 * For showing, never a key. */
const bareName = (name: string): string => name.replace(/(^|[\\/])civitai_\d+_(?=[^\\/]*$)/i, "$1");

/** A file's name as it is shown. Never a key. */
export const shownName = (name: string): string => bareName(stemOf(name));

/** The CivitAI version id in a name its node pack saves under, or null.
 * Mirrors the backend's `saved_version`. */
export const savedVersion = (name: string): number | null => {
  const m = /^civitai_(\d+)_./i.exec(stemOf(name));
  return m ? Number(m[1]) : null;
};

/** What tells one checkpoint from another, whatever folder or file type it is
 *  loaded from. Mirrors the backend's `strengths.ckpt_key`; both read
 *  `tests/fixtures/mirrored/checkpoint_keys.json`. */
export function ckptKey(name: string | null | undefined): string {
  let key = (name ?? "").split(/[\\/]/).pop()!.trim().toLowerCase();
  while (/.\.(safetensors|ckpt|pth|pt|bin|gguf|sft)$/.test(key)) key = key.replace(/\.[^.]+$/, "");
  return key;
}

/** Ends a model's file name. */
export const MODEL_EXT = /\.(safetensors|ckpt|pth|pt|bin|gguf|sft)$/i;

export type ModelKind = "checkpoint" | "lora" | "embedding";

/** What a model's own rows are kept under. Mirrors the backend's `key_of`. */
export const modelKey = (kind: ModelKind, file: string): string => (kind === "checkpoint" ? ckptKey(file) : stemOf(file));

export type NameOf = (kind: ModelKind, file: string) => string;

type Changed = { field: string; before?: string | number | null; after?: string | number | null; text?: string };

/** A recipe's change with its checkpoint or LoRA (`stem:0.8`) by the name it
 * is shown under. Pure. */
export function namedChange<C extends Changed>(c: C, nameOf: NameOf): C {
  const kind = c.field;
  if (kind !== "checkpoint" && kind !== "lora") return c;
  const named = (v: string | number | null | undefined) => {
    if (typeof v !== "string") return v;
    const [, name, weight] = /^(.*?)(:-?[\d.]+)?$/.exec(v)!;
    return nameOf(kind, name) + (weight ?? "");
  };
  const before = named(c.before), after = named(c.after);
  // In the server's line: what was, then what is.
  let text = c.text;
  if (text != null) {
    const at = c.after == null ? -1 : text.lastIndexOf(String(c.after));
    if (at >= 0) text = text.slice(0, at) + after + text.slice(at + String(c.after).length);
    if (c.before != null) text = text.replace(String(c.before), () => String(before));
  }
  return { ...c, before, after, ...(text != null ? { text } : {}) };
}
