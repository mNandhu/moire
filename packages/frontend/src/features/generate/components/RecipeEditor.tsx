import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Ban, Plus, RotateCcw, X } from "lucide-react";
import { Picker, type PickerOption } from "@/components/ui/Picker";
import { onRadioKeys } from "@/components/ui/Segmented";
import { cn } from "@/lib/cn";
import { fewImagesNote } from "@/features/characters/lib/character";
import { useChipBorderStyle } from "@/features/tags/hooks/useTagMarks";
import { displayWord } from "@/features/generate/lib/compose";
import { useModelProfiles, type CharacterLora, type Gender, type LoraRow, type Recipe, type RecipePatch } from "@/features/generate/lib/generate";
import { basesText, fits, loraBases } from "@/features/generate/lib/baseModels";
import { flushStrength, rowPatch, saveRecipe, stepStrength } from "@/features/generate/lib/recipeSaves";
import { toggleDropped } from "@/features/generate/lib/recipe";
import { FieldLabel } from "@/components/ui/FieldLabel";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { LoraFold } from "./LoraFold";
import { useBaseOptions } from "./models/BasePickers";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { TagAddInput } from "@/features/tags/components/TagAddInput";
import { TagPill } from "./TagPill";
import { Tooltip } from "@/components/ui/Tooltip";

const NO_LORA = "\u0000none";
const ANY_BASE = "Any base model";

/** One row: the LoRA for some base models, or none for them. `lora` null is
 * a row just added, with nothing picked yet. */
function LoraRowEdit({ row, recipe, installed, invalid, label, onPick, onStrength, onReset }: {
  row: { bases: readonly string[]; lora: LoraRow | null };
  recipe: Recipe;
  installed: readonly string[];
  invalid: boolean;
  label: string;
  /** A LoRA's file or stem; "" for none. */
  onPick: (lora: string) => void;
  onStrength: (strength: number, lora: CharacterLora) => void;
  /** Back to what the row was without the user's pick. */
  onReset?: () => void;
}) {
  const { data: profiles } = useModelProfiles();
  const nameOf = useModelName();
  const { bases, lora } = row;
  const opts: PickerOption[] = useMemo(() => {
    const runs = (made: readonly string[]) => !bases.length || bases.some((b) => fits(made, b, profiles));
    const used = recipe.candidates.map((c) => ({
      runs: runs(c.bases),
      option: { value: c.file ?? c.stem, label: nameOf("lora", c.stem), keywords: c.stem, detail: basesText(c.bases) || undefined, hint: c.images.toLocaleString(), dim: !c.file, group: `Used with ${label}` },
    }));
    const taken = new Set(recipe.candidates.map((c) => c.stem));
    const rest = installed.filter((n) => !taken.has(stemOf(n))).map((n) => {
      const made = loraBases(stemOf(n), profiles);
      return { runs: runs(made), option: { value: n, label: nameOf("lora", n), keywords: n, detail: basesText(made) || undefined, group: "Installed" } };
    });
    const all = [...used, ...rest];
    return [
      { value: NO_LORA, label: "No LoRA" },
      ...all.filter((o) => o.runs).map((o) => o.option),
      ...all.filter((o) => !o.runs).map((o) => ({ ...o.option, group: "Other base models", dim: true })),
    ];
  }, [recipe.candidates, installed, label, bases, profiles, nameOf]);
  const name = bases.join(", ") || ANY_BASE;
  const picked = lora?.stem != null ? lora : null;
  return (
    <li>
      <div className="mb-1 flex min-h-6 items-center gap-2 text-xs">
        <span className="min-w-0 truncate text-neutral-300">{name}</span>
        {picked && !picked.file && (
          <Tooltip content="This ComfyUI doesn't have this LoRA, so it is left out of the prompt" className="shrink-0">
            <span tabIndex={0} className="inline-flex items-center gap-1 rounded text-amber-200"><Ban size={12} /> Not installed</span>
          </Tooltip>
        )}
        {onReset && (
          <Tooltip content={lora ? "Back to the LoRA picked from the library" : undefined} bubble className="ml-auto shrink-0">
            <button type="button" onClick={onReset} aria-label={lora ? `Reset the LoRA for ${name}` : `Don't add ${name}`}
              className="rounded p-1 text-muted hover:bg-line hover:text-neutral-100">
              {lora ? <RotateCcw size={14} /> : <X size={14} />}
            </button>
          </Tooltip>
        )}
      </div>
      <div className="flex items-center gap-2">
        <div className={cn("min-w-0 flex-1", invalid && "rounded-lg ring-1 ring-red-700", picked && !picked.file && "[&_button>span]:line-through")}>
          <Picker aria-label={`LoRA for ${name}`} value={picked ? (picked.file ?? picked.stem) : lora ? NO_LORA : ""} options={opts}
            placeholder={picked ? nameOf("lora", picked.stem) : "Choose a LoRA"} onChange={(v) => onPick(v === NO_LORA ? "" : v)} searchable portal className="w-full" />
        </div>
        {picked?.file && <NumberStepper label={`LoRA strength for ${name}`} value={picked.strength} onChange={(n) => onStrength(n, picked)} step={0.05} min={-4} max={4} small hideLabel />}
      </div>
    </li>
  );
}

/** The character's LoRAs, a row for each base model that has its own. */
function LoraRows({ recipe, installed, rejected, label }: {
  recipe: Recipe;
  installed: readonly string[];
  rejected?: ReadonlySet<string>;
  label: string;
}) {
  const patch = useRecipePatch(recipe.tag);
  const setStrength = useLoraStrength(recipe.tag);
  const bases = useBaseOptions();
  // A row asked for, until its LoRA is picked: a base model, "" for any.
  const [adding, setAdding] = useState<string | null>(null);
  const rows: { bases: readonly string[]; lora: LoraRow | null }[] = recipe.loras.map((l) => ({ bases: l.bases, lora: l }));
  const has = (base: string) => recipe.loras.some((l) => (base ? l.bases.length === 1 && l.bases[0] === base : !l.bases.length));
  if (adding !== null && !has(adding)) rows.push({ bases: adding ? [adding] : [], lora: null });
  else if (!rows.length) rows.push({ bases: [], lora: { stem: null, file: null, strength: null, images: 0, bases: [], edited: false } });
  const others = [...bases, { value: NO_LORA, label: ANY_BASE }].filter((o) => !has(o.value === NO_LORA ? "" : o.value));
  return (
    <LoraFold recipe={recipe} at="editor" title="Character LoRA" refused={recipe.loras.some((l) => !!l.file && !!rejected?.has(l.file))} className="font-medium text-muted">
      <ul aria-label="Character LoRAs" className="space-y-3">
        {rows.map(({ bases, lora }) => (
          <LoraRowEdit key={bases.join("\n")} row={{ bases, lora }} recipe={recipe} installed={installed} label={label}
            invalid={!!lora?.file && !!rejected?.has(lora.file)}
            onPick={(v) => patch.mutate(rowPatch(bases, { lora: v }), { onSuccess: () => { if (!lora) setAdding(null); } })}
            onStrength={setStrength}
            onReset={!lora ? () => setAdding(null) : lora.edited ? () => patch.mutate(rowPatch(bases, null)) : undefined} />
        ))}
      </ul>
      {recipe.loras.length > 0 && adding === null && others.length > 0 && (
        <Picker aria-label="Add for another base model" value="" options={others} searchable portal className="mt-2"
          listClassName={{ pop: "w-60" }} onChange={(v) => setAdding(v === NO_LORA ? "" : v)}
          trigger={() => <span className="inline-flex items-center gap-1.5 py-1 text-xs text-muted hover:text-neutral-100"><Plus size={13} /> Add for another base model</span>} />
      )}
    </LoraFold>
  );
}

/** Saves a change to a character's recipe and puts the result in the cache. */
export function useRecipePatch(tag: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (p: RecipePatch) => saveRecipe(qc, tag, p) });
}

/** Sets the strength of one of a character's LoRAs: shown at once, a run of
 * clicks saved once, and what still waits saved on leaving. */
export function useLoraStrength(tag: string) {
  const qc = useQueryClient();
  useEffect(() => () => flushStrength(qc, tag), [qc, tag]);
  return useCallback((strength: number, lora: CharacterLora) => stepStrength(qc, tag, strength, lora), [qc, tag]);
}

const GENDERS: { value: Gender; label: string }[] = [
  { value: "girl", label: "Girl" },
  { value: "boy", label: "Boy" },
  { value: "other", label: "Other" },
];

/** Girl / boy / other, for the count tags Generate writes (1girl, 1boy...).
 * Picking the one already set by hand goes back to what their images say;
 * amber while it's unknown. */
export function GenderPick({ recipe, onPick, small }: { recipe: Recipe; onPick: (g: Gender | null) => void; small?: boolean }) {
  const unknown = recipe.gender == null;
  const read = recipe.gender_read ? GENDERS.find((g) => g.value === recipe.gender_read)?.label.toLowerCase() : null;
  return (
    <Tooltip
      className="shrink-0"
      content={
        recipe.gender_set
          ? `Set by you${read ? `; their images say ${read}` : ""}`
          : unknown
            ? "Their images don't say. Pick one so the prompt gets the right count tags"
            : "Read from their images"
      }
    >
      <div
        role="radiogroup"
        aria-label="Gender"
        onKeyDown={onRadioKeys}
        className={cn(
          "inline-flex shrink-0 gap-0.5 rounded-lg border p-0.5",
          unknown ? "border-dashed border-amber-500/60 bg-amber-500/5" : "border-line bg-canvas",
        )}
      >
        {GENDERS.map((g, i) => {
          const on = recipe.gender === g.value;
          return (
            <button
              key={g.value}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on || (unknown && !i) ? 0 : -1}
              onClick={() => onPick(on && recipe.gender_set ? null : g.value)}
              className={cn(
                "rounded-md font-medium transition-colors",
                small ? "px-1.5 py-0.5 text-xs" : "px-2.5 py-1 text-sm",
                on
                  ? recipe.gender_set
                    ? "bg-brand-600 text-white"
                    : "bg-line text-neutral-100"
                  : unknown
                    ? "text-amber-200 hover:bg-amber-500/10"
                    : "text-muted hover:bg-line hover:text-neutral-100",
              )}
            >
              {g.label}
            </button>
          );
        })}
      </div>
    </Tooltip>
  );
}

/**
 * A recipe's editable parts: identity tags (drop a computed one, add your
 * own) and its LoRA for each base model. Changes are saved to the recipe at once, so
 * the composer and the character page show the same thing. With `off`
 * (Generate's card), a tag's X strikes it for this batch only, and tags
 * are added and LoRAs picked in the Edit dialog instead.
 */
export function RecipeEditor({
  recipe,
  label,
  installedLoras,
  rejectedLoras,
  off,
}: {
  recipe: Recipe;
  label: string;
  installedLoras: readonly string[];
  rejectedLoras?: ReadonlySet<string>;
  off?: { tags: readonly string[]; toggle: (tag: string) => void };
}) {
  const chipBorderStyle = useChipBorderStyle();
  const patch = useRecipePatch(recipe.tag);
  const added = recipe.identity.filter((c) => c.added).map((c) => c.tag);
  // Only about computed tags: the ones you added aren't a guess.
  const note = recipe.identity.some((c) => !c.added) ? fewImagesNote(recipe.identity_images) : null;
  const taken = useMemo(() => new Set([recipe.tag, ...recipe.identity.map((c) => c.tag)]), [recipe]);
  return (
    <>
      <div>
        <FieldLabel>Gender</FieldLabel>
        <GenderPick recipe={recipe} onPick={(gender) => patch.mutate({ gender })} />
      </div>
      <div>
        <FieldLabel>Identity</FieldLabel>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center rounded-md border border-brand-700 bg-brand-900/30 px-2 py-0.5 text-sm text-brand-100"
          >
            {displayWord(recipe.tag)}
          </span>
          {off
            ? recipe.identity
                .filter((c) => !c.dropped)
                .map((c) => {
                  const struck = off.tags.includes(c.tag);
                  return (
                    <TagPill
                      key={c.tag}
                      tag={c.tag}
                      struck={struck}
                      style={chipBorderStyle(c.tag)}
                      onToggle={() => off.toggle(c.tag)}
                      actionLabel={`${struck ? "Bring back" : "Leave out"} ${displayWord(c.tag)}`}
                    />
                  );
                })
            : recipe.identity.map((c) => (
                <TagPill
                  key={c.tag}
                  tag={c.tag}
                  struck={c.dropped}
                  style={chipBorderStyle(c.tag)}
                  className={c.added && !c.dropped ? "border-brand-800" : undefined}
                  onToggle={() =>
                    patch.mutate(
                      c.added ? { added: added.filter((a) => a !== c.tag) } : { dropped: toggleDropped(recipe, c.tag) },
                    )
                  }
                  actionLabel={`${c.dropped ? "Restore" : c.added ? "Remove" : "Drop"} ${displayWord(c.tag)}`}
                />
              ))}
          {!off && <TagAddInput ariaLabel="Add identity tag" taken={taken} onAdd={(tag) => !taken.has(tag) && patch.mutate({ added: [...added, tag] })} />}
        </div>
        {note && <p className="mt-1.5 text-xs text-faint">{note}</p>}
      </div>
      {!off && <LoraRows recipe={recipe} installed={installedLoras} rejected={rejectedLoras} label={label} />}
    </>
  );
}
