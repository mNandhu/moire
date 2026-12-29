import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Dialog, DialogFooter } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { useToast } from "@/components/ui/Toasts";
import { AvatarCropper } from "./AvatarCropper";
import { MergeCharacterButton, MergedCharacters } from "./MergeCharacterButton";
import { EditableText } from "./EditableText";
import { cn } from "@/lib/cn";
import {
  deleteCharacter,
  setTagThumbnail,
  updateCharacter,
} from "@/features/tags/lib/tagMutations";
import { TAGS_KEY } from "@/features/tags/lib/queries";
import { useComfyModels, useRecipe } from "@/features/generate/lib/generate";
import { RecipeEditor } from "@/features/generate/components/RecipeEditor";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { loadDraft, saveDraft } from "@/features/generate/lib/generateDraft";
import {
  SWATCHES,
  characterColours,
  characterName,
  cropFocus,
  startCrop,
  type CharacterPage,
  type CharacterPatch,
  type Crop,
} from "@/features/characters/lib/character";
import { errorText } from "@/lib/api";

/**
 * What the user decides for a character: the name and series shown, the
 * colour their page is lit with, where their avatar is centred, whether the
 * tag is a character at all (the tagger's list can be wrong), and what
 * Generate writes for them (identity tags and character LoRA, saved as they
 * change). A character made by hand can be deleted here while no image has
 * them; any other can be merged into another character, and the ones merged
 * into this one split off again.
 */
export function CharacterEditDialog({
  open,
  onClose,
  c,
}: {
  open: boolean;
  onClose: () => void;
  c: CharacterPage;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { push } = useToast();
  const fromTag = characterName(c.tag);
  // Mounted only while open (see CharacterPage), so these start from the
  // stored values each time and a refetch of `c` can't wipe a draft.
  const [name, setName] = useState(c.name ?? "");
  const [series, setSeries] = useState(c.series ?? "");
  const [color, setColor] = useState<string | null>(c.color);
  // The avatar's crop: untouched (undefined), back to Moiré's (null), or
  // the one the user framed.
  const [crop, setCrop] = useState<Crop | null | undefined>(undefined);
  const [notCharacter, setNotCharacter] = useState(c.kind === "general");

  const auto = characterColours({ ...c, color: null })[0];
  const { data: recipe } = useRecipe(c.tag);
  const { data: models } = useComfyModels();

  const confirm = useConfirm();
  const removal = useMutation({
    mutationFn: async () => {
      await deleteCharacter(c.tag);
      // Not left picked in the composer.
      const draft = loadDraft();
      if (draft.characters.includes(c.tag))
        saveDraft({
          ...draft,
          characters: draft.characters.filter((t) => t !== c.tag),
        });
      await qc.invalidateQueries({ queryKey: TAGS_KEY });
    },
    onSuccess: () => {
      onClose();
      navigate("/tags");
    },
    onError: (e) => push(`Couldn't delete: ${errorText(e)}`, "error"),
  });
  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${name || fromTag.name}?`,
      message:
        "Their identity tags, LoRA and own outfits go too. Shared outfits stay.",
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (ok) removal.mutate();
  };

  const save = useMutation({
    mutationFn: async () => {
      const patch: CharacterPatch = {};
      // Opening a field fills in the name Moiré works out; left as it was,
      // that stays worked out, not stored.
      const changed = (v: string, stored: string | null, fallback: string | null) =>
        v !== (stored ?? "") && !(!stored && v === (fallback ?? ""));
      if (changed(name, c.name, fromTag.name)) patch.name = name;
      if (changed(series, c.series, fromTag.series)) patch.series = series;
      if (color !== c.color) patch.color = color ?? "";
      if (crop === null && c.focus) {
        patch.focus_x = "";
        patch.focus_y = "";
        patch.focus_size = "";
      }
      if (notCharacter !== (c.kind === "general"))
        patch.kind = notCharacter ? "general" : "";
      if (Object.keys(patch).length) await updateCharacter(c.tag, patch);
      // A framing belongs to its image: kept with it, pinning the avatar
      // Moiré picked so a new pick doesn't take the framing along.
      if (crop && c.thumb_image_id) await setTagThumbnail(c.tag, c.thumb_image_id, cropFocus(crop));
      await qc.invalidateQueries({ queryKey: TAGS_KEY });
      return patch;
    },
    onSuccess: (patch) => {
      onClose();
      if (patch.kind === "general")
        navigate(`/tags?${new URLSearchParams({ tag: c.tag })}`);
    },
    onError: (e) => push(`Couldn't save: ${errorText(e)}`, "error"),
  });

  // In the second column when there is one: the first is the taller.
  const merged = c.merged.length > 0 && (
    <Field label={`Merged into ${name || fromTag.name}`}>
      <MergedCharacters c={c} onMain={onClose} />
    </Field>
  );

  // Not closed mid-save: its onSuccess still closes and may navigate.
  const close = () => {
    if (!save.isPending && !removal.isPending) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Edit character"
      className={recipe ? "max-w-4xl" : "max-w-lg"}
      footer={
        <DialogFooter
          onCancel={close}
          onConfirm={() => save.mutate()}
          pending={save.isPending}
          disabled={removal.isPending}
          start={
            c.made ? (
              <Button
                variant="ghost"
                className="text-red-300"
                onClick={() => void remove()}
                pending={removal.isPending}
                disabled={save.isPending}
              >
                Delete character
              </Button>
            ) : (
              <MergeCharacterButton
                c={c}
                fromName={name || fromTag.name}
                onMerged={onClose}
                disabled={save.isPending}
              />
            )
          }
        />
      }
    >
      <div className={recipe ? "grid gap-x-8 gap-y-5 md:grid-cols-2" : ""}>
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <EditableText
              id="character-name"
              label="Name"
              value={name}
              fallback={fromTag.name}
              onChange={setName}
            />
            <EditableText
              id="character-series"
              label="Series"
              value={series}
              fallback={fromTag.series}
              onChange={setSeries}
            />
          </div>

          {/* A framing is kept with its image: none for the picture they were made from. */}
          {c.thumb_url && c.thumb_image_id && c.aspect && (
            <Field label="Avatar">
              <AvatarCropper
                src={c.thumb_url}
                aspect={c.aspect}
                crop={
                  crop ??
                  startCrop({ face: c.face, focus: crop === null ? null : c.focus, aspect: c.aspect })
                }
                onChange={setCrop}
                className="max-w-72"
                aside={
                  (crop || (c.focus && crop !== null)) && (
                    <Button size="sm" variant="ghost" onClick={() => setCrop(null)}>
                      {c.face ? "Back to face" : "Reset"}
                    </Button>
                  )
                }
              />
            </Field>
          )}

          <Field
            label="Colour"
            hint="Lights the page. Auto reads it from their hair and eye tags."
          >
            <div className="flex flex-wrap gap-2">
              <Swatch
                colour={auto}
                label="Auto"
                on={color === null}
                onPick={() => setColor(null)}
              />
              {SWATCHES.map((s) => (
                <Swatch
                  key={s}
                  colour={s}
                  on={color === s}
                  onPick={() => setColor(s)}
                />
              ))}
            </div>
          </Field>

          {!recipe && merged}

          {!c.made && (
            <Checkbox
              id="character-not"
              checked={notCharacter}
              onChange={setNotCharacter}
              label="Not a character"
              hint="Treat this tag as an ordinary tag: no character page, no avatar on images."
            />
          )}
        </div>
        {recipe && (
          <div className="space-y-5 self-start">
            <section className="space-y-4 rounded-lg border border-line p-4">
              <h3 className="text-xs font-medium text-muted">For Generate</h3>
              <RecipeEditor
                recipe={recipe}
                label={name || fromTag.name}
                installedLoras={models?.loras ?? []}
              />
            </section>
            {merged}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Swatch({
  colour,
  label,
  on,
  onPick,
}: {
  colour: string | undefined;
  label?: string;
  on: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={on}
      aria-label={label ?? colour}
      className={cn(
        "relative h-8 rounded-full ring-1 ring-line inline-flex items-center justify-center text-2xs font-medium text-white",
        label ? "px-3" : "w-8",
        on && "ring-2 ring-white",
      )}
      style={{ background: colour ?? "#3b3946" }}
    >
      {label}
      {on && !label && <Check size={14} />}
    </button>
  );
}
