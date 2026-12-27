import { MEMORY_TEXT_MAX } from "../lib/limits";
import { Info } from "lucide-react";
import { Button, Input, Picker, Tooltip } from "@/components/ui";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import type { Memory, MemoryFields, MemoryScope } from "../lib/memoryApi";
import { ABOUT_OPTIONS, KEY_EXAMPLE, SCOPE_OPTIONS, fieldsError, keyLabel } from "../lib/memory";

/** An info mark beside a label: hover or focus it for what the label means. */
export function About({ what, children }: { what: string; children: React.ReactNode }) {
  return (
    <Tooltip content={children}>
      <span tabIndex={0} role="img" aria-label={`About ${what}`} className="inline-flex rounded p-1 text-faint hover:text-muted">
        <Info size={13} />
      </span>
    </Tooltip>
  );
}

/** One framed editor for a note or an example's reason: the text, then when
 * it is used and what it is about, with Cancel and Save on the same bar. */
export function Editor({ value, onChange, onSave, onCancel, pending, kind = "note" }: {
  value: MemoryFields;
  onChange: (f: MemoryFields) => void;
  onSave: () => void;
  onCancel: () => void;
  pending: boolean;
  kind?: Memory["kind"];
}) {
  const key = keyLabel(value.scope);
  const why = fieldsError(value, kind);
  return (
    <div className="rounded-xl border border-line-strong bg-surface focus-within:border-brand-500/60">
      <AutoTextarea
        autoFocus
        aria-label={kind === "note" ? "Note" : "Why this image"}
        placeholder={kind === "note" ? "e.g. I like film grain and lots of empty space" : "Why this image (optional)"}
        maxLength={MEMORY_TEXT_MAX}
        value={value.text}
        onChange={(e) => onChange({ ...value, text: e.target.value })}
        className="block min-h-16 w-full bg-transparent px-3.5 py-3 text-sm text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none"
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line/60 px-3 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs text-muted">Use for</span>
          <Picker aria-label="Use for" value={value.scope} options={SCOPE_OPTIONS}
            onChange={(v) => onChange({ ...value, scope: v as MemoryScope, scope_key: v === "global" ? "" : value.scope_key })} />
          {key && (
            <Input aria-label={key} placeholder={KEY_EXAMPLE[value.scope]} value={value.scope_key} className="w-44"
              onChange={(e) => onChange({ ...value, scope_key: e.target.value })} />
          )}
          {value.scope === "style" && (
            <About what="styles">
              {`Used when your message names the style in quotes: style "${value.scope_key.trim() || "film noir"}"`}
            </About>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">About</span>
          <Picker aria-label="What it is about" value={value.facet} options={ABOUT_OPTIONS}
            onChange={(v) => onChange({ ...value, facet: v as MemoryFields["facet"] })} />
          <About what="aspects">Left out when your message is only about something else: a note on light sits out a request about framing.</About>
        </div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
          <Tooltip content={value.text.trim() ? why : null}>
            <Button size="sm" variant="primary" disabled={!!why} pending={pending} onClick={onSave}>Save</Button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
