import type { PickerOption } from "@/components/ui/Picker";
import type { Memory, MemoryFields, MemoryScope } from "./memoryApi";

/** The longest note the server keeps (services/llm/memory.py MAX_TEXT). */
export const MAX_TEXT = 500;

export const SCOPE_OPTIONS: PickerOption[] = [
  { value: "global", label: "Always" },
  { value: "style", label: "A style" },
  { value: "checkpoint", label: "A checkpoint" },
  { value: "character", label: "A character" },
];

export const FACET_OPTIONS: PickerOption[] = [
  { value: "", label: "Any aspect" },
  ...["light", "framing", "texture", "colour", "proportions", "mood", "subject", "other"].map((f) => ({
    value: f,
    label: f[0].toUpperCase() + f.slice(1),
  })),
];

const KEY_NOUN: Record<Exclude<MemoryScope, "global">, string> = {
  style: "Style",
  checkpoint: "Checkpoint",
  character: "Character",
};

/** The scope key field's name for `scope` (none for Always). Pure. */
export const keyLabel = (scope: MemoryScope): string | null => (scope === "global" ? null : KEY_NOUN[scope]);

/** Where a memory applies, as its chip reads: "Always", "Style: film noir". Pure. */
export function scopeText(m: Pick<Memory, "scope" | "scope_key">): string {
  return m.scope === "global" ? "Always" : `${KEY_NOUN[m.scope]}: ${m.scope_key}`;
}

/** Why the fields can't be saved yet, or null. Mirrors the server's checks. Pure. */
export function fieldsError(f: MemoryFields, kind: Memory["kind"] = "note"): string | null {
  const text = f.text.trim();
  if (kind === "note" && !text) return "Write the note first";
  if (text.length > MAX_TEXT) return `Keep it under ${MAX_TEXT} characters`;
  if (f.scope !== "global" && !f.scope_key.trim()) return `Name the ${KEY_NOUN[f.scope].toLowerCase()} first`;
  return null;
}

/** The fields a form starts from: a memory's own, or a new note's. Pure. */
export const fieldsOf = (m?: Memory): MemoryFields =>
  m ? { text: m.text, scope: m.scope, scope_key: m.scope_key, facet: m.facet } : { text: "", scope: "global", scope_key: "", facet: "" };

/** Where a memory came from, as its row says. Pure. */
export function sourceText(m: Pick<Memory, "source">): string {
  return m.source.kind === "chat" ? "From a chat" : m.source.kind === "image" ? "From an image" : "Added here";
}
