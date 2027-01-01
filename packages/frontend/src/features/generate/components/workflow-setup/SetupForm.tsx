import { useState } from "react";
import { CircleAlert, Loader2 } from "lucide-react";
import { Button, Checkbox, Input, Picker, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { GeneratorSetup, GeneratorSlots } from "@/features/generate/lib/generate";
import {
  SAMPLING_KEYS,
  canSave,
  checklist,
  finalSlots,
  groupTicked,
  leaveOut,
  pathKey,
  pickStart,
  readsWeights,
  setReadsWeights,
  tickGroup,
} from "@/features/generate/lib/generatorSetup";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { BasesPicker } from "@/features/generate/components/models/BasePickers";
import { PromptSlot } from "./PromptSlot";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { PER_REQUEST_MAX } from "@/features/generate/lib/generationLimits";
import { NodeName, SetupRow } from "./SetupRow";

/** The setup form for a discovered graph: the prompts, then the rest as rows. */
export function SetupForm({
  setup,
  initialName,
  saving,
  saveLabel,
  onSave,
}: {
  setup: GeneratorSetup;
  initialName: string;
  saving: boolean;
  saveLabel: string;
  onSave: (v: { name: string; slots: GeneratorSlots; defaults: { base: string; negative: string }; bases: string[] | null }) => void;
}) {
  const [slots, setSlots] = useState<GeneratorSlots>(setup.slots);
  const [name, setName] = useState(initialName);
  const nameOf = useModelName();
  const [base, setBase] = useState(setup.defaults.base);
  const [negative, setNegative] = useState(setup.defaults.negative);
  const [lorasOn, setLorasOn] = useState(!!setup.slots.lora_model || !setup.found.lora);
  const [bases, setBases] = useState(setup.bases);
  const items = checklist(setup, slots);
  const lora = setup.found.lora;
  const ckpt = setup.found.checkpoint;

  const save = () => {
    onSave({ name: name.trim() || initialName, slots: finalSlots(slots, lorasOn, lora), defaults: { base, negative }, bases });
  };

  // Only what needs a look: the rest is as expected.
  const issues = items.filter((i) => !i.ok || i.note);
  const inGenerate = [...(slots.width && slots.height ? ["size"] : []), ...SAMPLING_KEYS.filter((k) => slots[k] || (k === "clip_skip" && setup.found.clip_skip)).map((k) => k.replace("_", " "))];

  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
      <div className="space-y-5">
        <PromptSlot
          setup={setup}
          side="positive"
          slots={slots}
          onSlots={setSlots}
          text={base}
          onText={setBase}
          offer={{ tags: setup.offer, without: setup.base_without }}
        />
        <PromptSlot setup={setup} side="negative" slots={slots} onSlots={setSlots} text={negative} onText={setNegative} />
      </div>

      <div>
        <label htmlFor="wf-name" className="mb-1.5 block text-[13px] font-medium text-neutral-200">
          Name
        </label>
        <Input id="wf-name" value={name} onChange={(e) => setName(e.target.value)} />

        <dl className="mt-3 divide-y divide-line">
          <SetupRow label="Checkpoint">
            {ckpt ? (
              <>
                <div className="truncate">{nameOf("checkpoint", ckpt.value)}</div>
                {ckpt.installed === false && <div className="text-xs text-amber-200">Not on ComfyUI</div>}
                <Checkbox
                  checked={!!slots.checkpoint}
                  onChange={(on) => {
                    const next = { ...slots };
                    if (on) next.checkpoint = ckpt.path;
                    else delete next.checkpoint;
                    setSlots(next);
                  }}
                  label="Choose it in Generate"
                />
              </>
            ) : (
              <span className="text-muted">Set in the workflow</span>
            )}
          </SetupRow>

          <SetupRow label="Base models">
            <BasesPicker label="Base models" value={bases ?? setup.bases_read} none="Any" onChange={setBases} />
          </SetupRow>

          <SetupRow label="LoRAs">
            {(setup.found.loras ?? []).map((l) => {
              const out = (slots.drop_loras ?? []).includes(l.node);
              return (
                <div key={l.node}>
                  <Checkbox
                    checked={!out}
                    onChange={(on) => setSlots(leaveOut(slots, l.node, !on))}
                    label={
                      <span className="flex items-baseline gap-2">
                        <span className={cn("min-w-0 truncate", out && "text-faint line-through")}>{nameOf("lora", l.name)}</span>
                        {l.strength != null && <span className="text-xs text-faint">{+l.strength.toFixed(2)}</span>}
                      </span>
                    }
                  />
                  {l.installed === false && <div className="pl-[26px] text-xs text-amber-200">Not on ComfyUI</div>}
                </div>
              );
            })}
            {lora ? (
              <Tooltip
                content={`Added after ${lora.model.title} #${lora.model.ref[0]}${lora.clip ? "" : ", to the model only: it has no CLIP output"}`}
              >
                <span className="block w-fit">
                  <Checkbox checked={lorasOn} onChange={setLorasOn} label="Let Moiré add LoRAs" />
                </span>
              </Tooltip>
            ) : (
              <Checkbox
                checked={!!slots.lora_text}
                onChange={(on) => setSlots((s) => ({ ...s, lora_text: on || undefined }))}
                label="Write LoRAs into the prompt"
              />
            )}
          </SetupRow>

          {setup.input_images.length > 0 && (
            <SetupRow label="Starting image">
              {setup.input_images.map((img) => (
                <Checkbox
                  key={img.node}
                  checked={slots.image?.[0] === img.node}
                  onChange={(on) => setSlots(pickStart(setup, slots, on ? img.node : null))}
                  label={<NodeName title={img.title} id={img.node} />}
                />
              ))}
              {slots.image && (
                <Picker
                  aria-label="Strength"
                  className="w-full"
                  value={slots.denoise ? pathKey(slots.denoise) : ""}
                  placeholder="Strength: choose a node"
                  options={setup.strengths.map((s) => ({ value: pathKey(s.path), label: s.title, detail: `#${s.path[0]} ${s.path[1]}, ${s.value}` }))}
                  onChange={(key) => setSlots({ ...slots, denoise: setup.strengths.find((s) => pathKey(s.path) === key)?.path })}
                />
              )}
            </SetupRow>
          )}

          <SetupRow label="Random seed">
            {setup.seeds.length === 0 && <span className="text-muted">None found</span>}
            {setup.seeds.map((g) => {
              const nodes = [...new Map(g.inputs.flatMap((i) => i.used_by).map((u) => [u.node, u])).values()];
              return (
                <Checkbox
                  key={g.value}
                  checked={groupTicked(slots, g)}
                  onChange={(on) => setSlots(tickGroup(slots, g, on))}
                  label={
                    nodes.length
                      ? nodes.map((u, i) => (
                          <span key={u.node}>
                            {i > 0 && ", "}
                            <NodeName title={u.title} id={u.node} />
                          </span>
                        ))
                      : `Seed ${g.value}`
                  }
                />
              );
            })}
          </SetupRow>

          {slots.batch_size && (
            <SetupRow label="Images per run">
              <NumberStepper
                label="Images per run"
                hideLabel
                small
                value={slots.per_request ?? 1}
                onChange={(n) => setSlots({ ...slots, per_request: n })}
                step={1}
                min={1}
                max={PER_REQUEST_MAX}
              />
            </SetupRow>
          )}

          <SetupRow label="Tag weights">
            <Tooltip content="Lets the chat change how strong a tag is. Untick if this workflow ignores it.">
              <span className="block w-fit">
                <Checkbox
                  checked={readsWeights(setup, slots)}
                  onChange={(on) => setSlots((s) => setReadsWeights(setup, s, on))}
                  label="Reads (tag:1.2)"
                />
              </span>
            </Tooltip>
          </SetupRow>

          <SetupRow label="Set in Generate">
            {inGenerate.length ? (
              <span className="first-letter:uppercase block">{inGenerate.join(", ")}</span>
            ) : (
              <span className="text-muted">Size and sampling stay the workflow's</span>
            )}
          </SetupRow>

          {setup.outputs.some((o) => o.saves) && (
            <SetupRow label="Saves to">
              {setup.outputs.filter((o) => o.saves).map((o) => (
                <div key={o.node} className="break-words">
                  {o.prefix || <NodeName title={o.title} id={o.node} />}
                </div>
              ))}
            </SetupRow>
          )}
        </dl>

        {issues.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {issues.map((i) => (
              <li key={i.label} className={cn("flex items-start gap-2 text-[13px]", i.ok ? "text-muted" : "text-amber-200")}>
                <CircleAlert size={14} className="mt-0.5 shrink-0" />
                {i.label}
              </li>
            ))}
          </ul>
        )}
        <Button variant="primary" className="mt-4 w-full" disabled={!canSave(items) || saving} onClick={save}>
          {saving && <Loader2 size={16} className="animate-spin" />}
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
