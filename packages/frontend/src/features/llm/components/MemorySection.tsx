import { Fragment, useState } from "react";
import { ImageOff, Info, Pencil, Plus, Trash2 } from "lucide-react";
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
import { ABOUT_OPTIONS, KEY_EXAMPLE, MAX_TEXT, SCOPE_OPTIONS, fieldsError, fieldsOf, keyLabel, scopeText, sourceText } from "../lib/memory";

type Side = "local" | "hosted";
const SIDES: readonly [Side, string][] = [["local", "Your server"], ["hosted", "Hosted"]];
const KINDS = [
  ["text", "Notes", null],
  ["pixels", "Example images", "The picture itself, sent only when you attach it to a message."],
] as const;

/** An info mark beside a label: hover or focus it for what the label means. */
function About({ what, children }: { what: string; children: React.ReactNode }) {
  return (
    <Tooltip content={children}>
      <span tabIndex={0} role="img" aria-label={`About ${what}`} className="inline-flex rounded p-1 text-faint hover:text-muted">
        <Info size={13} />
      </span>
    </Tooltip>
  );
}

function useSet() {
  const save = useSaveMemorySettings();
  const toast = useToast();
  const set = (patch: Partial<MemorySettings>) =>
    save.mutate(patch, { onError: (e) => toast.push(`Couldn't save the setting: ${errorText(e)}`, "error") });
  return { set, pending: save.isPending };
}

/** Whether memory is used at all, and whether comparisons join it. */
function Use({ settings }: { settings: MemorySettings }) {
  const { set, pending } = useSet();
  return (
    <div className="divide-y divide-line/60">
      <div className="flex min-h-10 items-center justify-between gap-4 py-1">
        <span className="text-sm text-neutral-100">Pause memory</span>
        <Switch size="md" aria-label="Pause memory" on={settings.paused} disabled={pending}
          onChange={(on) => set({ paused: on })} />
      </div>
      <div className={cn("flex min-h-10 items-center justify-between gap-4 py-1", settings.paused && "opacity-60")}>
        <span className="flex items-center gap-1 text-sm text-neutral-100">
          Remember comparisons
          <About what="remembering comparisons">
            Which result you preferred when you compare two in Conversation, and what changed between them. The assistant can then
            tell which changes keep working. Deleting the conversation deletes them.
          </About>
        </span>
        <Switch size="md" aria-label="Remember comparisons" on={settings.trial_history}
          disabled={pending || settings.paused} onChange={(on) => set({ trial_history: on })} />
      </div>
    </div>
  );
}

/** What may go to a server you run and to a hosted provider: notes apart
 * from example images. */
function Sharing({ settings }: { settings: MemorySettings }) {
  const { set, pending } = useSet();
  const now: Side = settings.hosted ? "hosted" : "local";
  return (
    <div role="group" aria-label="What memory may send" className={cn("grid grid-cols-[1fr_auto_auto] items-center gap-x-6 gap-y-2", settings.paused && "opacity-60")}>
      <span />
      {SIDES.map(([side, label]) => (
        <span key={side} className="flex items-center justify-center gap-1.5 text-xs text-muted">
          {label}
          {settings.configured && side === now && <Badge tone="brand">In use</Badge>}
        </span>
      ))}
      {KINDS.map(([kind, label, why]) => (
        <Fragment key={kind}>
          <span className="flex min-h-7 items-center gap-1 text-sm text-neutral-100">
            {label}
            {why && <About what={label.toLowerCase()}>{why}</About>}
          </span>
          {SIDES.map(([side, sideLabel]) => {
            const key = `${kind}_${side}` as const;
            return (
              <span key={side} className="flex justify-center">
                <Switch size="md" aria-label={`${label}: ${sideLabel}`} on={settings[key]}
                  disabled={pending || settings.paused} onChange={(on) => set({ [key]: on })} />
              </span>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

/** One framed editor for a note or an example's reason: the text, then when
 * it is used and what it is about, with Cancel and Save on the same bar. */
function Editor({ value, onChange, onSave, onCancel, pending, kind = "note" }: {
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
        maxLength={MAX_TEXT}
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

/** "Add a note", which opens the editor in its place. */
function AddNote() {
  const [fields, setFields] = useState<MemoryFields | null>(null);
  const add = useAddMemory();
  const toast = useToast();
  if (!fields) {
    return (
      <button type="button" onClick={() => setFields(fieldsOf())}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong text-sm text-muted transition-colors hover:border-brand-500/60 hover:text-neutral-100">
        <Plus size={15} />Add a note
      </button>
    );
  }
  return (
    <Editor value={fields} onChange={setFields} onCancel={() => setFields(null)} pending={add.isPending}
      onSave={() => add.mutate(fields, {
        onSuccess: () => setFields(null),
        onError: (e) => toast.push(`Couldn't save the note: ${errorText(e)}`, "error"),
      })} />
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
  return (
    <li className="flex gap-3 py-3" aria-label={m.kind === "example" ? "Example" : "Note"}>
      {m.kind === "example" && <Thumb m={m} />}
      <div className="min-w-0 flex-1 space-y-1.5">
        {draft ? (
          <Editor value={draft.fields} onChange={(fields) => setDraft({ ...draft, fields })} kind={m.kind}
            onCancel={() => setDraft(null)} onSave={save} pending={edit.isPending} />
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
      <Section
        title={
          <span className="flex items-center gap-1">
            Saved notes
            <About what="saved notes">
              Your lasting preferences, which the assistant follows in Conversation. You can also save one there by typing
              “Remember this: soft light”, or save an output as an example image.
            </About>
          </span>
        }
        actions={data.items.length > 0 && (
          <Button size="sm" variant="ghost" className="-ml-2.5" onClick={clearAll} pending={clear.isPending}>Forget all</Button>
        )}
      >
        {data.items.length > 0 && (
          <ul aria-label="Saved memories" className="-mt-3 mb-3 divide-y divide-line/60">
            {data.items.map((m) => <Item key={m.id} m={m} />)}
          </ul>
        )}
        <AddNote />
      </Section>
      <Section title="Options">
        <Use settings={data.settings} />
      </Section>
      <Section
        title={
          <span className="flex items-center gap-1">
            Sharing
            <About what="sharing">What may be sent along with your messages, to a model on your own server and to a hosted provider.</About>
          </span>
        }
      >
        <Sharing settings={data.settings} />
      </Section>
    </div>
  );
}
