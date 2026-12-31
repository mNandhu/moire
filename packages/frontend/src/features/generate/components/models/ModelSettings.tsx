import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, RotateCcw } from "lucide-react";
import { Button, Picker } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { ckptKey } from "@/features/metadata/lib/modelNames";
import type { WorkflowFamily } from "@/features/metadata/lib/workflows";
import { useSaveProfile } from "../../hooks/useProfileEdit";
import { baseDefaults, withPatch } from "../../lib/baseModels";
import { GENERATORS_KEY, MODELS_KEY, putGenerator, setLoraChoice, useComfyModels, useLoraPresets, useModelProfiles, usePresets, type Generator, type LoraPreset, type ModelDefaults } from "../../lib/generate";
import { changeDraft, isChanged, setDraft, useDrafts, type ProfileDraft, draftKey } from "../../lib/profileDrafts";
import { clipSkipLabel, samplerLabel } from "../../lib/sampling";
import { modelHref } from "../../lib/modelPage";
import { TestBadge } from "../TestBadge";
import { presetsOf } from "../../lib/generateForm";
import { LoraPresetDialog } from "../StyleLayer";
import { BasePicker, BasesPicker } from "./BasePickers";
import { PanelSection, Row, Rows } from "./PanelSection";
import { AddRow, DefaultsFields, Field, FieldAction } from "./ModelPanel";

/** The draft of a model's settings; none while they are only read. */
function useDraft(kind: "checkpoint" | "lora" | "workflow", name: string) {
  const key = draftKey(kind, name);
  const draft = useDrafts().get(key);
  return { draft, set: (d: ProfileDraft | null) => setDraft(key, d) };
}

/** The settings, with Edit, or Cancel and Save once editing. */
function Settings({ draft, saving, onEdit, onCancel, onSave, children }: {
  draft: ProfileDraft | undefined; saving: boolean; /** None: nothing to edit. */ onEdit?: () => void; onCancel: () => void; onSave: () => void; children: ReactNode;
}) {
  // Edit, Cancel and Save go once pressed: on to the first field, or back to Edit.
  const root = useRef<HTMLDivElement>(null);
  const editing = !!draft;
  const was = useRef(editing);
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    if (document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>(editing ? "fieldset :is(button, input, textarea)" : "[data-edit]")?.focus({ preventScroll: true });
  }, [editing]);
  return (
    <div ref={root}>
    <PanelSection title="Settings" held={!!draft}
      heading={isChanged(draft) ? <span role="status" className="font-medium text-amber-300">Unsaved changes</span> : undefined}
      action={!draft ? onEdit && (
        <Button data-edit size="sm" variant="ghost" onClick={onEdit}><Pencil size={13} /> Edit</Button>
      ) : (
        <>
          <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
          <Button size="sm" variant="primary" disabled={saving || !isChanged(draft)} onClick={onSave}>Save</Button>
        </>
      )}>
      {/* What was typed after Save would go with the draft it clears. */}
      <fieldset disabled={saving} className="contents">{children}</fieldset>
    </PanelSection>
    </div>
  );
}

/** An installed checkpoint's base model and what Generate starts it on. */
export function CheckpointSettings({ file }: { file: string }) {
  const nameOf = useModelName();
  const { data: models } = useComfyModels();
  const { data: profiles } = useModelProfiles();
  const { data: presets } = usePresets();
  const { draft, set } = useDraft("checkpoint", file);
  const save = useSaveProfile("checkpoint", file);
  const [saving, setSaving] = useState(false);
  const saved = profiles?.checkpoints.find((c) => c.name === file);
  if (!profiles || !saved) return null;
  const p = (draft ? withPatch(profiles, "checkpoint", file, draft).checkpoints.find((c) => c.name === file) : undefined) ?? saved;
  // Typed back to what it was: no change.
  const kept = (text: string | undefined, id: string | undefined) => (text === (presets?.find((x) => x._id === id)?.text ?? "") ? undefined : text);
  const change = (patch: ProfileDraft) => set(changeDraft(draft ?? {}, {
    ...patch,
    ...("prefix_text" in patch && { prefix_text: kept(patch.prefix_text, saved.defaults.prefix) }),
    ...("negative_text" in patch && { negative_text: kept(patch.negative_text, saved.defaults.negative) }),
  }, saved));
  const onSave = async () => {
    setSaving(true);
    if (await save(draft!)) set(null);
    setSaving(false);
  };
  return (
    <Settings draft={draft} saving={saving} onEdit={() => set({})} onCancel={() => set(null)} onSave={() => void onSave()}>
      {draft ? (
        <div className="space-y-4 p-4">
          <Field label="Base model">
            <BasePicker value={p.base} none="As the file says" placeholder={draft.bases === null ? "As the file says" : undefined} onChange={(b) => change({ bases: b ? [b] : null })} />
          </Field>
          <DefaultsFields value={p.defaults} inherited={baseDefaults(p.base, profiles)} models={models} onPatch={change}
            own={{ model: ckptKey(file), name: nameOf("checkpoint", file), prefix: draft.prefix_text, negative: draft.negative_text }} />
        </div>
      ) : (
        <Rows>
          <Row label="Base model">{p.base ?? <span className="text-amber-300">Not set</span>}</Row>
          <DefaultRows own={p.defaults} inherited={baseDefaults(p.base, profiles)} />
        </Rows>
      )}
    </Settings>
  );
}

/** What Generate starts on, its base model's dimmed. */
function DefaultRows({ own, inherited }: { own: ModelDefaults; inherited: ModelDefaults }) {
  const { data: presets } = usePresets();
  const all = { ...inherited, ...own };
  // Its own goes by what it says: its name is the checkpoint's.
  const preset = (id: string | undefined) => {
    const p = id ? presets?.find((x) => x._id === id) : undefined;
    return p?.model ? p.text : p?.name;
  };
  const rows: [keyof ModelDefaults, string, string | number | undefined, string][] = [
    ["prefix", "Prefix", preset(all.prefix), "None"],
    ["negative", "Negative", preset(all.negative), "None"],
    ["sampler", "Sampler", all.sampler && samplerLabel(all.sampler), "Workflow's own"],
    ["scheduler", "Scheduler", all.scheduler?.replace(/_/g, " "), "Workflow's own"],
    ["steps", "Steps", all.steps, "Workflow's own"],
    ["cfg", "CFG", all.cfg, "Workflow's own"],
    ["clip_skip", "Clip skip", all.clip_skip != null ? clipSkipLabel(all.clip_skip) : undefined, "Workflow's own"],
  ];
  return rows.map(([k, label, value, none]) => (
    <Row key={k} label={label} dim={own[k] == null}>{value ?? none}</Row>
  ));
}

/** What a LoRA works with, which file it is, and its activation presets. */
export function LoraSettings({ stem, file }: { stem: string; file: string | undefined }) {
  const qc = useQueryClient();
  const { push } = useToast();
  const { data: models } = useComfyModels();
  const { data: profiles } = useModelProfiles();
  const { data: presets } = useLoraPresets();
  const { draft, set } = useDraft("lora", stem);
  const save = useSaveProfile("lora", stem);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<LoraPreset | "new" | null>(null);
  const saved = profiles?.loras.find((l) => l.stem === stem);
  const match = models?.matching.find((m) => m.stem === stem);
  const files = match && match.files.length > 1 ? match.files : null;
  if (!saved && !file && !files) return null;
  const p = (draft && profiles ? withPatch(profiles, "lora", stem, draft).loras.find((l) => l.stem === stem) : undefined) ?? saved;
  const change = (patch: ProfileDraft) => set(changeDraft(draft ?? {}, patch, saved, match?.name ?? undefined));
  const onSave = async () => {
    setSaving(true);
    const { file: chosen, ...patch } = draft!;
    // What fails to save stays in the draft.
    let left: ProfileDraft = isChanged(patch) && !(await save(patch)) ? patch : {};
    if (chosen) {
      try {
        await setLoraChoice(stem, chosen);
        await qc.invalidateQueries({ queryKey: MODELS_KEY });
      } catch (e) {
        left = { ...left, file: chosen };
        push(`Not saved: ${errorText(e)}`, "error");
      }
    }
    set(isChanged(left) ? left : null);
    setSaving(false);
  };
  const mine = presetsOf(stem, presets);
  return (
    <Settings draft={draft} saving={saving} onEdit={() => set({})} onCancel={() => set(null)} onSave={() => void onSave()}>
      {draft ? (
        <div className="space-y-4 p-4">
          {p && (
            <Field label="Works with">
              <BasesPicker label="Works with" value={p.bases} none={p.set || draft.bases !== undefined ? "As the file says" : "Not known"} onChange={(bases) => change({ bases })} />
            </Field>
          )}
          {files && (
            <Field label="File">
              <Picker aria-label="File" className="w-full" value={draft.file ?? match?.name ?? ""} options={files.map((f) => ({ value: f, label: f }))}
                placeholder={`Choose one of ${files.length}`} onChange={(f) => change({ file: f })} />
            </Field>
          )}
        </div>
      ) : (
        <Rows>
          {p && <Row label="Works with">{p.bases.join(", ") || <span className="text-amber-300">Not set</span>}</Row>}
          {files && <Row label="File">{match?.name ?? <span className="text-amber-300">Choose one of {files.length}</span>}</Row>}
        </Rows>
      )}
      {file && (draft || mine.length > 0) && (
        <div className="border-t border-line px-4 py-3">
        <Field label="Activation presets">
          <ul className="divide-y divide-line">
            {mine.map((x) => (
              <li key={x._id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-neutral-100">{x.name}</span>
                  <span className="line-clamp-2 font-mono text-xs text-muted">{x.text}</span>
                </span>
                {draft && <FieldAction label={`Edit ${x.name}`} tip="Edit preset" onClick={() => setDialog(x)}><Pencil size={13} /></FieldAction>}
              </li>
            ))}
          </ul>
          {draft && <AddRow onClick={() => setDialog("new")}>New preset</AddRow>}
        </Field>
        </div>
      )}
      {dialog && file && (
        <LoraPresetDialog lora={file} preset={dialog === "new" ? null : dialog} initialText="" onClose={() => setDialog(null)} onSaved={() => {}} />
      )}
    </Settings>
  );
}

/** The base models one of Generate's workflows runs, and how it is set up. */
export function WorkflowSettings({ gen, family }: { gen: Generator; family: WorkflowFamily | undefined }) {
  const nameOf = useModelName();
  const qc = useQueryClient();
  const { push } = useToast();
  const { draft, set } = useDraft("workflow", gen._id);
  const [saving, setSaving] = useState(false);
  const own = gen.checkpoint_default ?? gen.fixed.checkpoint;
  // None picked is "Any" here, not the way back to what its checkpoint says.
  const change = (bases: string[] | null) =>
    set((bases ? [...bases].sort().join() === [...gen.bases].sort().join() : !gen.bases_set) ? {} : { bases });
  const said = draft?.bases === undefined ? gen.bases_set : draft.bases !== null;
  const onSave = async () => {
    setSaving(true);
    try {
      await putGenerator(gen._id, { bases: draft!.bases });
      await qc.invalidateQueries({ queryKey: GENERATORS_KEY });
      set(null);
    } catch (e) {
      push(`Not saved: ${errorText(e)}`, "error");
    }
    setSaving(false);
  };
  return (
    <Settings draft={draft} saving={saving} onEdit={gen.kind === "custom" ? () => set({}) : undefined} onCancel={() => set(null)} onSave={() => void onSave()}>
      {draft && (
        <div className="border-b border-line p-4">
        <Field label="Base models" action={said && <FieldAction label="Reset Base models" tip="Back to what its checkpoint says" onClick={() => change(null)}><RotateCcw size={12} /></FieldAction>}>
          <BasesPicker label="Base models" value={draft.bases === undefined ? gen.bases : (draft.bases ?? [])} none="Any" unset={draft.bases === null ? "As its checkpoint says" : undefined} onChange={change} />
        </Field>
        </div>
      )}
      <Rows>
        {!draft && <Row label="Base models" dim={!gen.bases.length}>{gen.bases.join(", ") || "Any"}</Row>}
        {own && <Row label="Its checkpoint"><Link to={modelHref("checkpoint", own)} className="hover:text-white hover:underline">{nameOf("checkpoint", own)}</Link></Row>}
        <Row label="Test run"><TestBadge gen={gen} plain /></Row>
        {family?.id && <Row label="Set up from"><Link to={modelHref("workflow", family.id)} className="hover:text-white hover:underline">{family.name}</Link></Row>}
      </Rows>
    </Settings>
  );
}
