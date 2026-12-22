import { useState } from "react";
import { ImageOff, Pencil, Trash2 } from "lucide-react";
import { Section } from "@/components/ui/Card";
import { Badge, Button, Input, Picker, Tooltip } from "@/components/ui";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import { Switch } from "@/components/ui/Switch";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toasts";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/api";
import {
  type Memory,
  type MemoryFields,
  type MemoryScope,
  type MemorySettings,
  useAddMemory,
  useClearMemory,
  useEditMemory,
  useForgetMemory,
  useMemory,
  useSaveMemorySettings,
} from "../lib/memoryApi";
import { FACET_OPTIONS, MAX_TEXT, SCOPE_OPTIONS, fieldsError, fieldsOf, keyLabel, scopeText, sourceText } from "../lib/memory";

type Side = "local" | "hosted";
const SIDES: readonly [Side, string][] = [["local", "Your server"], ["hosted", "Hosted"]];
const KINDS = [
  ["text", "Notes", null],
  ["pixels", "Example images", "Only images you pick to attach. A note never attaches one."],
] as const;

/** Pause, and what may go to a server you run and to a hosted provider:
 * notes apart from example images. */
function Sharing({ settings }: { settings: MemorySettings }) {
  const save = useSaveMemorySettings();
  const toast = useToast();
  const set = (patch: Partial<MemorySettings>) =>
    save.mutate(patch, { onError: (e) => toast.push(`Couldn't save the setting: ${errorText(e)}`, "error") });
  const now: Side = settings.hosted ? "hosted" : "local";
  return (
    <div className="divide-y divide-line/60">
      <div className="flex min-h-9 items-center justify-between gap-4 py-1">
        <span className="text-sm text-neutral-100">Pause memory</span>
        <Switch size="md" aria-label="Pause memory" on={settings.paused} disabled={save.isPending}
          onChange={(on) => set({ paused: on })} />
      </div>
      <div className={cn("flex min-h-9 items-center justify-between gap-4 py-1", settings.paused && "opacity-60")}>
        <Tooltip content="Your comparisons and trials in Conversation, kept with each thread so later ones can be counted together. Deleting the thread deletes them.">
          <span className="text-sm text-neutral-100">Keep trial history</span>
        </Tooltip>
        <Switch size="md" aria-label="Keep trial history" on={settings.trial_history}
          disabled={save.isPending || settings.paused} onChange={(on) => set({ trial_history: on })} />
      </div>
      <div role="group" aria-label="What memory may send" className={cn("grid grid-cols-[1fr_auto_auto] items-center gap-x-6 gap-y-1 py-2", settings.paused && "opacity-60")}>
        <span />
        {SIDES.map(([side, label]) => (
          <span key={side} className="flex items-center justify-center gap-1.5 text-xs text-muted">
            {label}
            {settings.configured && side === now && <Badge tone="brand">In use</Badge>}
          </span>
        ))}
        {KINDS.map(([kind, label, why]) => (
          <Row key={kind} label={label} why={why}>
            {SIDES.map(([side, sideLabel]) => {
              const key = `${kind}_${side}` as const;
              return (
                <span key={side} className="flex justify-center">
                  <Switch size="md" aria-label={`${label}: ${sideLabel}`} on={settings[key]}
                    disabled={save.isPending || settings.paused} onChange={(on) => set({ [key]: on })} />
                </span>
              );
            })}
          </Row>
        ))}
      </div>
    </div>
  );
}

function Row({ label, why, children }: { label: string; why: string | null; children: React.ReactNode }) {
  const name = <span className="py-1 text-sm text-neutral-100">{label}</span>;
  return (
    <>
      {why ? <Tooltip content={why}>{name}</Tooltip> : name}
      {children}
    </>
  );
}

/** A note's text, where it applies and which aspect: new, or an edit. */
function Fields({ value, onChange, kind = "note" }: { value: MemoryFields; onChange: (f: MemoryFields) => void; kind?: Memory["kind"] }) {
  const key = keyLabel(value.scope);
  return (
    <div className="space-y-2">
      <AutoTextarea
        aria-label={kind === "note" ? "Note" : "Why this image"}
        placeholder={kind === "note" ? "Keep the grain and the empty space" : "Why this image (optional)"}
        maxLength={MAX_TEXT}
        value={value.text}
        onChange={(e) => onChange({ ...value, text: e.target.value })}
        className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-neutral-100 placeholder:text-faint focus:border-brand-500/70"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Picker aria-label="Applies to" value={value.scope} options={SCOPE_OPTIONS}
          onChange={(v) => onChange({ ...value, scope: v as MemoryScope, scope_key: v === "global" ? "" : value.scope_key })} />
        {key && (
          <Input aria-label={key} placeholder={key} value={value.scope_key} className="w-48"
            onChange={(e) => onChange({ ...value, scope_key: e.target.value })} />
        )}
        <Picker aria-label="Aspect" value={value.facet} options={FACET_OPTIONS}
          onChange={(v) => onChange({ ...value, facet: v as MemoryFields["facet"] })} />
      </div>
    </div>
  );
}

function AddNote() {
  const [fields, setFields] = useState<MemoryFields>(fieldsOf());
  const add = useAddMemory();
  const toast = useToast();
  const why = fieldsError(fields);
  const submit = () =>
    add.mutate(fields, {
      onSuccess: () => setFields(fieldsOf()),
      onError: (e) => toast.push(`Couldn't save the note: ${errorText(e)}`, "error"),
    });
  return (
    <div className="space-y-2 py-2">
      <Fields value={fields} onChange={setFields} />
      <div className="flex justify-end">
        <Tooltip content={fields.text.trim() ? why : null}>
          <Button variant="primary" size="sm" disabled={!!why} pending={add.isPending} onClick={submit}>Remember</Button>
        </Tooltip>
      </div>
    </div>
  );
}

function Thumb({ m }: { m: Memory }) {
  if (m.image?.state === "ok") return <img src={m.image.thumb_url} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" />;
  return (
    <Tooltip content={m.image?.state === "hidden" ? "Hidden by quarantine or the sensitivity filter" : "No longer in the library"}>
      <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-raised text-faint">
        <ImageOff size={16} aria-label={m.image?.state === "hidden" ? "Image hidden" : "Image gone"} />
      </span>
    </Tooltip>
  );
}

function Item({ m }: { m: Memory }) {
  const [draft, setDraft] = useState<{ fields: MemoryFields; revision: number } | null>(null);
  const edit = useEditMemory();
  const forget = useForgetMemory();
  const confirm = useConfirm();
  const toast = useToast();
  const save = () =>
    draft && edit.mutate({ ...draft.fields, id: m.id, revision: draft.revision }, {
      onSuccess: () => setDraft(null),
      onError: (e) => toast.push(`Couldn't save the change: ${errorText(e)}`, "error"),
    });
  const drop = async () => {
    const ok = await confirm({ title: "Forget this?", message: m.text || "This example image", confirmLabel: "Forget", tone: "danger" });
    if (ok) forget.mutate(m.id, { onError: (e) => toast.push(`Couldn't forget it: ${errorText(e)}`, "error") });
  };
  const why = draft && fieldsError(draft.fields, m.kind);
  return (
    <li className="flex gap-3 py-3" aria-label={m.kind === "example" ? "Example" : "Note"}>
      {m.kind === "example" && <Thumb m={m} />}
      <div className="min-w-0 flex-1 space-y-1.5">
        {draft ? (
          <>
            <Fields value={draft.fields} onChange={(fields) => setDraft({ ...draft, fields })} kind={m.kind} />
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
              <Tooltip content={why}>
                <Button size="sm" variant="primary" disabled={!!why} pending={edit.isPending} onClick={save}>Save</Button>
              </Tooltip>
            </div>
          </>
        ) : (
          <>
            {m.text && <p className="break-words text-sm text-neutral-100">{m.text}</p>}
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-faint">
              <Badge tone="neutral" className="max-w-full [overflow-wrap:anywhere]">{scopeText(m)}</Badge>
              {m.facet && <Badge tone="info">{m.facet}</Badge>}
              <span>{sourceText(m)}</span>
              {m.revision > 1 && <span>· edited</span>}
            </div>
          </>
        )}
      </div>
      {!draft && (
        <div className="flex shrink-0 items-start gap-1">
          <Button size="sm" variant="ghost" aria-label="Edit" onClick={() => setDraft({ fields: fieldsOf(m), revision: m.revision })}><Pencil size={14} /></Button>
          <Button size="sm" variant="ghost" aria-label="Forget" onClick={drop}><Trash2 size={14} /></Button>
        </div>
      )}
    </li>
  );
}

/** Settings → LLM → Memory: what the assistant may remember, and where it may go. */
export function MemorySection() {
  const { data } = useMemory();
  const clear = useClearMemory();
  const confirm = useConfirm();
  const toast = useToast();
  if (!data) return null;
  const clearAll = async () => {
    const ok = await confirm({ title: "Forget everything?", message: `${data.items.length} saved ${data.items.length === 1 ? "memory" : "memories"} go for good.`, confirmLabel: "Forget all", tone: "danger" });
    if (ok) clear.mutate(undefined, { onError: (e) => toast.push(`Couldn't clear memory: ${errorText(e)}`, "error") });
  };
  return (
    <div className="space-y-4">
      <Section title="Sharing">
        <Sharing settings={data.settings} />
      </Section>
      <Section
        title="Saved"
        actions={data.items.length > 0 && (
          <Button size="sm" variant="ghost" onClick={clearAll} pending={clear.isPending}>Forget all</Button>
        )}
      >
        <AddNote />
        {data.items.length > 0 ? (
          <ul aria-label="Saved memories" className="divide-y divide-line/60 border-t border-line/60">
            {data.items.map((m) => <Item key={m.id} m={m} />)}
          </ul>
        ) : (
          <p className="border-t border-line/60 py-3 text-sm text-faint">Nothing saved yet</p>
        )}
      </Section>
    </div>
  );
}
