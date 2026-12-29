import { plural } from "@/lib/format";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import { useContext, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowLeftRight, ArrowUpRight, Ban, CircleAlert, Pencil, UserRound, X } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { Dialog } from "@/components/ui/Dialog";
import { ButtonLink } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { CharacterPicker } from "@/features/characters/components/CharacterPicker";
import { useCharacterLookup, useCharacters } from "@/features/characters/lib/queries";
import { cn } from "@/lib/cn";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { characterHref, displayName } from "@/features/characters/lib/character";
import { displayWord } from "@/features/generate/lib/compose";
import { basesText, loraFor } from "@/features/generate/lib/baseModels";
import { recipeStuck, useModelProfiles, useRecipe, useStarterOutfits, type Outfit, type Recipe } from "@/features/generate/lib/generate";
import { isNotFound } from "@/lib/api";
import { characterTags } from "@/features/generate/lib/recipe";
import { tagRepeats } from "@/features/generate/lib/prompt/promptRepeats";
import { BreakableName } from "./BreakableName";
import { NarrowLayers } from "./LayerFrame";
import { PromptRepeats } from "./PromptRepeats";
import { FieldLabel } from "@/components/ui/FieldLabel";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { ExpandButton } from "./Layers";
import { GenderPick, RecipeEditor, useLoraStrength, useRecipePatch } from "./RecipeEditor";
import { replaceCharacter } from "@/features/generate/lib/generateForm";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import { OutfitChips, OutfitPicker } from "@/features/characters/components/outfits/Outfit";
import { useCharacterOutfits } from "@/features/characters/hooks/useOutfitData";
import { isStarter, pickOf, toggleWorn, wornTags, type OutfitPick, type Outfits } from "@/features/characters/lib/outfit";
import { SaveOutfitDialog } from "@/features/characters/components/outfits/SaveOutfitDialog";
import { unescapeParens } from "@/features/tags/lib/tags";
import { useAttireGroups } from "@/features/tags/lib/queries";

/** An amber dashed badge on the Character line: something left out or wrong. */
const WARN_BADGE =
  "inline-flex items-center gap-1.5 rounded-md border border-dashed border-amber-700/70 bg-amber-950/20 px-1.5 py-0.5 text-xs text-amber-200";

/** On a phone, a line of its own at the end of a wrapping row. */
const OWN_LINE = "max-sm:order-1 max-sm:min-w-0 max-sm:shrink max-sm:basis-full";
/** Indented past the row's label (4.5rem) and gap, so it starts under the name. */
const UNDER_NAME = "max-sm:pl-[5.25rem]";

/**
 * The Character layer: a line (avatar, name, the identity tags it adds), its
 * outfit and its LoRA under it, that unfolds the recipe editor below it; the pencil opens
 * just the recipe. With no character, just the picker.
 */
function CharacterRow({
  flat = false,
  value,
  onChange,
  installedLoras,
  rejectedLoras,
  open = false,
  onPickerClose,
  taken,
  outfit,
  onOutfit,
  prompt,
  onPrompt,
  off,
  loraSwitch,
  loraBlocked,
  base = null,
}: {
  flat?: boolean;
  value: string | null;
  onChange: (tag: string | null) => void;
  /** Identity tags struck for this batch, and the toggle. */
  off?: { tags: readonly string[]; toggle: (tag: string) => void };
  /** Its LoRA switched off for this batch, and the toggle. */
  loraSwitch?: { off: boolean; toggle: () => void };
  /** Why this workflow takes no LoRAs, when it doesn't. */
  loraBlocked?: ReactNode;
  /** The checkpoint's base model: which of the character's LoRAs is used. */
  base?: string | null;
  installedLoras: readonly string[];
  rejectedLoras: ReadonlySet<string>;
  taken?: readonly string[];
  /** What they wear in this batch. */
  outfit?: OutfitPick;
  onOutfit?: (pick: OutfitPick | null) => void;
  /** The Prompt, to flag the tags this character (and what they wear)
   * already sends. */
  prompt?: string;
  onPrompt?: (text: string) => void;
  /** With no character: the picker starts open. */
  open?: boolean;
  onPickerClose?: () => void;
}) {
  const [expanded, setExpanded] = useState(flat);
  const [editing, setEditing] = useState(false);
  const { data: everyone } = useCharacters();
  const entry = useMemo(() => everyone?.find((c) => c.tag === value) ?? null, [everyone, value]);
  const applied = useContext(AppliedEditContext);
  const recipeState = useRecipe(value);
  const { data: recipe, error } = recipeState;
  const { data: profiles } = useModelProfiles();
  const setStrength = useLoraStrength(value ?? "");
  const genderPatch = useRecipePatch(value ?? "");
  const narrow = useContext(NarrowLayers);
  const label = !flat && !narrow && <span className="w-[4.5rem] shrink-0 text-xs font-medium text-muted">Character</span>;

  if (!value) {
    return (
      <div className={flat ? "py-1" : "flex min-h-[3.25rem] items-center gap-3 px-4 py-2"}>
        {label}
        <div className="w-72 max-w-full">
          <CharacterPicker value={null} onChange={onChange} defaultOpen={open} onClose={onPickerClose} taken={taken} />
        </div>
      </div>
    );
  }
  const { name } = displayName(entry ?? { tag: value });
  const kept = recipe?.identity.filter((c) => !c.dropped && !off?.tags.includes(c.tag)).map((c) => displayWord(c.tag)) ?? [];
  const { lora, misfit } = recipe ? loraFor(recipe, base, profiles) : { lora: null, misfit: null };
  const ownLine = cn(OWN_LINE, !flat && UNDER_NAME);
  return (
    <div className={flat ? "py-2" : "px-4 py-2"}>
      {/* The same row open or folded, so the chevron stays under the mouse. A
          click on it toggles; its own buttons and the picker keep theirs. */}
      <div
        className={cn("flex min-h-[2.25rem] items-center gap-3 max-sm:flex-wrap max-sm:gap-y-1", !flat && "cursor-pointer")}
        onClick={(e) => {
          if (!flat && !(e.target as HTMLElement).closest("button, a, input, [role=listbox], [role=dialog]")) setExpanded((x) => !x);
        }}
      >
      {label}
      {/* On a phone the tags go on a line of their own, under the name and the buttons. */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5 max-sm:contents">
        <div className="min-w-0 max-sm:flex-1">
        <CharacterPicker
          value={value}
          onChange={onChange}
          align="left"
          taken={taken}
          trigger={() => (
            <span className={cn("group/pick -mx-1 inline-flex max-w-[calc(100%+0.5rem)] items-center gap-2.5 rounded-md px-1 py-0.5 hover:bg-line/60", value && applied?.added.includes(value) && "edit-added")}>
              {entry ? (
                <CharacterAvatar
                  src={entry.thumb_url}
                  face={entry.face}
                  focus={entry.focus}
                  aspect={entry.aspect}
                  letter={name}
                  className="h-7 w-7 text-xs ring-1 ring-line"
                />
              ) : (
                <UserRound size={18} className="text-faint" />
              )}
              <span className="min-w-0 text-left font-semibold leading-snug [overflow-wrap:anywhere] text-neutral-50">{name}</span>
              <ArrowLeftRight size={13} className="shrink-0 text-faint touch:hidden opacity-0 transition-opacity group-hover/pick:opacity-100" />
            </span>
          )}
        />
        </div>
        {recipe && recipe.gender == null && <GenderPick recipe={recipe} onPick={(gender) => genderPatch.mutate({ gender })} small />}
        {/* Folded, each tag strikes on a click, as the outfit's do; open, the Identity row below has them (and the x). */}
        {recipeStuck(recipeState) ? (
          // Never loads: no such character (a name saved before it changed,
          // or one since deleted), or the request failed. Switch or remove it.
          <span className={cn("min-w-0 flex-1", ownLine)}>
            <span className={WARN_BADGE}>
              <CircleAlert size={12} />
              {isNotFound(error) ? "Not found" : "Didn't load"}
            </span>
          </span>
        ) : expanded || narrow ? (
          <span className="min-w-0 flex-1 max-sm:hidden" />
        ) : off && recipe ? (
          <StrikeList
            tags={recipe.identity.filter((c) => !c.dropped).map((c) => c.tag)}
            struck={(tag) => off.tags.includes(tag)}
            onToggle={off.toggle}
            className={ownLine}
          />
        ) : (
          <span className={cn("min-w-0 flex-1 truncate text-xs text-faint", ownLine)}>
            {kept.join(", ")}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={() => setEditing(true)}
        disabled={!recipe}
        aria-label="Edit tags"
        className="shrink-0 rounded p-1 text-muted hover:bg-line hover:text-neutral-100 disabled:opacity-40"
      >
        <Pencil size={14} />
      </button>
      {!flat && <ExpandButton open={expanded} onToggle={() => setExpanded((x) => !x)} />}
      <button
        type="button"
        onClick={() => onChange(null)}
        aria-label="Remove character"
        className="rounded p-1 text-muted hover:bg-line hover:text-neutral-100"
      >
        <X size={14} />
      </button>
      </div>
      {onOutfit && <WearsLine character={value} outfit={outfit} onOutfit={onOutfit} folded={!expanded} />}
      {lora && <CharacterLora lora={lora} refused={!!lora.file && rejectedLoras.has(lora.file)} misfit={misfit} onStrength={(n) => setStrength(n, lora)} switched={loraSwitch} blocked={loraBlocked} />}
      {recipe && prompt !== undefined && onPrompt && (
        <PromptRepeats
          repeats={tagRepeats([...characterTags(recipe, off?.tags), ...wornTags(outfit)], prompt)}
          prompt={prompt}
          onPrompt={onPrompt}
        />
      )}
      {expanded && recipe && (
        <div className="mt-2 space-y-4 border-t border-line pb-2 pt-3">
          <RecipeEditor recipe={recipe} label={name} installedLoras={installedLoras} rejectedLoras={rejectedLoras} off={off} />
          {outfit && onOutfit && <OutfitFold character={value} outfit={outfit} onOutfit={onOutfit} />}
          {/* One only the tagger knows has no page yet. */}
          {entry && (
            <Link to={characterHref(value)} className="inline-block text-xs text-muted hover:text-neutral-100">
              {plural(recipe.count, "image")} · character page
            </Link>
          )}
        </div>
      )}
      {recipe && (
        <Dialog
          open={editing}
          onClose={() => setEditing(false)}
          title={name}
          titleAction={
            entry && <ButtonLink to={characterHref(value)} variant="ghost" size="sm" className="-mr-2" onClick={() => setEditing(false)}>
              Open character page
              <ArrowUpRight size={14} />
            </ButtonLink>
          }
        >
          <div className="space-y-4">
            <RecipeEditor recipe={recipe} label={name} installedLoras={installedLoras} rejectedLoras={rejectedLoras} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** A character's Outfit line: the outfit picker, and folded, its tags; a
 * click on one strikes it for this batch (or brings it back). */
function WearsLine({
  character,
  outfit,
  onOutfit,
  folded,
}: {
  character: string;
  outfit: OutfitPick | undefined;
  onOutfit: (pick: OutfitPick | null) => void;
  folded: boolean;
}) {
  const struck = new Set(outfit?.dropped);
  return (
    <div className="flex min-h-[2.25rem] min-w-0 items-center gap-3 max-sm:flex-wrap max-sm:gap-y-1">
      <span className="w-[4.5rem] shrink-0 text-xs font-medium text-muted">Outfit</span>
      <OutfitPicker character={character} value={outfit} onChange={onOutfit} className="min-w-0 max-sm:flex-1" />
      {folded && outfit && (
        <StrikeList tags={outfit.tags} struck={(tag) => struck.has(tag)} onToggle={(tag) => onOutfit(toggleWorn(outfit, tag))} className={cn(OWN_LINE, UNDER_NAME)} />
      )}
    </div>
  );
}

/** A character's LoRA line: its name (a click switches it off for this
 * batch) and its strength, saved to the character as Edit does. */
export function CharacterLora({
  lora,
  misfit,
  refused,
  onStrength,
  switched,
  blocked,
}: {
  lora: NonNullable<Recipe["lora"]>;
  /** The base models it is for, when not the checkpoint's: not sent. */
  misfit?: string[] | null;
  /** ComfyUI turned the last batch down over it. */
  refused?: boolean;
  onStrength: (n: number) => void;
  switched?: { off: boolean; toggle: () => void };
  /** Why this workflow takes no LoRAs, when it doesn't. */
  blocked?: ReactNode;
}) {
  const name = "min-w-0 text-left font-mono text-xs [overflow-wrap:anywhere]";
  const shown = useModelName()("lora", lora.file ?? lora.stem ?? "");
  return (
    <div className="flex min-h-[2.25rem] min-w-0 items-center gap-3">
      <span className={cn("w-[4.5rem] shrink-0 text-xs font-medium text-muted", blocked && "opacity-60")}>LoRA</span>
      {blocked ? (
        <>
          <span className={cn(name, "flex-1 text-faint opacity-60")}><BreakableName name={shown} /></span>
          <Tooltip content={blocked} className="shrink-0">
            <span tabIndex={0} className="rounded-md"><Badge>Off for this workflow</Badge></span>
          </Tooltip>
        </>
      ) : misfit ? (
        <>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn(name, "text-faint line-through")}><BreakableName name={shown} /></span>
            <span className="shrink-0 text-xs text-amber-300">For {basesText(misfit)}, not used</span>
          </span>
        </>
      ) : !lora.file ? (
        <Tooltip content="This ComfyUI doesn't have this LoRA, so it is left out of the prompt" bubble className="min-w-0">
          <span className={cn(WARN_BADGE, "max-w-full")}>
            <Ban size={12} className="shrink-0" />
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="min-w-0 font-mono line-through"><BreakableName name={shown} /></span>
              <span className="shrink-0">not used</span>
            </span>
          </span>
        </Tooltip>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {switched ? (
              <Tooltip content={switched.off ? "Off for this batch" : undefined} bubble className="min-w-0">
                <button
                  type="button"
                  onClick={switched.toggle}
                  aria-pressed={!switched.off}
                  aria-label={`Use ${shown}`}
                  className={cn(name, "-ml-1 rounded-md px-1 py-0.5 hover:bg-line/60", switched.off ? "text-faint line-through" : "text-neutral-300")}
                >
                  <BreakableName name={shown} />
                </button>
              </Tooltip>
            ) : (
              <span className={cn(name, "text-neutral-300")}><BreakableName name={shown} /></span>
            )}
            {refused && !switched?.off && <span className="shrink-0 text-xs text-red-300">Refused by ComfyUI</span>}
          </span>
          <span className={cn("shrink-0 transition-opacity", switched?.off && "opacity-40")}>
            <NumberStepper label={`${shown} strength`} value={lora.strength} onChange={onStrength} step={0.05} min={-4} max={4} small hideLabel />
          </span>
        </>
      )}
    </div>
  );
}

/** A folded row's tags as a comma list; a click on one strikes it for this
 * batch (or brings it back). */
export function StrikeList({
  tags,
  struck,
  onToggle,
  className,
  wrap,
}: {
  tags: readonly string[];
  struck: (tag: string) => boolean;
  onToggle: (tag: string) => void;
  className?: string;
  /** Every one shown, over as many lines as it takes, spelled as sent. */
  wrap?: boolean;
}) {
  return (
    <span className={cn("min-w-0 flex-1 text-xs text-faint", !wrap && "room-for-words", className)}>
    <span className={wrap ? "leading-relaxed [overflow-wrap:anywhere]" : "block truncate"}>
      {tags.map((tag, i) => (
        <span key={tag}>
          {i > 0 && ", "}
          <button
            type="button"
            aria-pressed={!struck(tag)}
            onClick={() => onToggle(tag)}
            className={cn("rounded-sm text-left hover:text-neutral-100", struck(tag) && "text-faint/60 line-through")}
          >
            {wrap ? unescapeParens(tag) : displayWord(tag)}
          </button>
        </span>
      ))}
    </span>
    </span>
  );
}

/** The unfolded character's outfit chips (edits are this batch's). */
function OutfitFold({
  character,
  outfit,
  onOutfit,
}: {
  character: string;
  outfit: OutfitPick;
  onOutfit: (pick: OutfitPick | null) => void;
}) {
  const { groups: known } = useCharacterOutfits(character);
  const { data: attireGroups } = useAttireGroups();
  // Tags added for this batch get their group from the attire list.
  const groups = useMemo(
    () => new Map([...Object.entries(attireGroups ?? {}), ...known]),
    [attireGroups, known],
  );
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <FieldLabel>Outfit tags</FieldLabel>
        {isStarter(outfit.id) && <SaveStarter character={character} outfit={outfit} groups={groups} onOutfit={onOutfit} />}
      </div>
      <OutfitChips pick={outfit} groups={groups} onChange={onOutfit} />
    </div>
  );
}

/** A starter outfit worn as it is, saved as the character's own: the dialog
 * starts from the tags worn now (this batch's edits too); once saved, the
 * character wears the saved one. */
function SaveStarter({
  character,
  outfit,
  groups,
  onOutfit,
}: {
  character: string;
  outfit: OutfitPick;
  groups: ReadonlyMap<string, string | null>;
  onOutfit: (pick: OutfitPick | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const { data: starters } = useStarterOutfits(character);
  const lookup = useCharacterLookup();
  const shipped = starters?.find((o) => o._id === outfit.id);
  const starter: Outfit = {
    _id: outfit.id,
    name: outfit.name,
    character: "",
    shared: true,
    starter: true,
    hidden: false,
    image_id: shipped?.image_id ?? null,
    thumb_url: shipped?.thumb_url ?? null,
    tags: wornTags(outfit).map((tag) => ({
      tag,
      group: groups.get(tag) ?? groups.get(tag.toLowerCase()) ?? null,
      checkable: shipped?.tags.find((x) => x.tag === tag)?.checkable ?? true,
    })),
  };
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Save as my outfit
      </Button>
      {open && (
        <SaveOutfitDialog
          open
          onClose={() => setOpen(false)}
          character={character}
          characterName={displayName(lookup.get(character) ?? { tag: character }).name}
          imageId={null}
          starter={starter}
          onSaved={(o) => onOutfit(pickOf(o))}
        />
      )}
    </>
  );
}

/**
 * The Character layer: one row per picked character, in prompt order, each
 * unfolding its recipe below. With none, just the picker.
 * `adding` (from Add character under them) shows one more row with the picker
 * open; `onAdded` is called when it closes, picked or not.
 */
export function CharacterLayer({
  flat = false,
  value,
  onChange,
  installedLoras,
  rejectedLoras,
  adding = false,
  onAdded,
  outfits,
  onOutfit,
  prompt,
  onPrompt,
  identityOff,
  onIdentityOff,
  loraOff,
  onLoraOff,
  loraBlocked,
  base = null,
}: {
  flat?: boolean;
  value: readonly string[];
  onChange: (tags: string[]) => void;
  /** Characters whose LoRA is off for this batch; and the toggle. */
  loraOff?: readonly string[];
  onLoraOff?: (character: string) => void;
  loraBlocked?: ReactNode;
  /** The checkpoint's base model: which of the character's LoRAs is used. */
  base?: string | null;
  /** Per character, identity tags struck for this batch; and the toggle. */
  identityOff?: Record<string, string[]>;
  onIdentityOff?: (character: string, tag: string) => void;
  outfits?: Outfits;
  onOutfit?: (character: string, pick: OutfitPick | null) => void;
  prompt?: string;
  onPrompt?: (text: string) => void;
  installedLoras: readonly string[];
  rejectedLoras: ReadonlySet<string>;
  adding?: boolean;
  onAdded?: () => void;
}) {
  const narrow = useContext(NarrowLayers);
  const add = (tag: string) => {
    if (!value.includes(tag)) onChange([...value, tag]);
  };
  if (!value.length) {
    return (
      <CharacterRow flat={flat}
        value={null}
        onChange={(t) => t && add(t)}
        installedLoras={installedLoras}
        rejectedLoras={rejectedLoras}
        open={adding}
        onPickerClose={onAdded}
      />
    );
  }
  return (
    // In the column a line across is a new part's: between two of this one it stops short.
    <div className={narrow ? "[&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:inset-x-4 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-line/60" : "divide-y divide-line"}>
      {value.map((tag, i) => (
        <CharacterRow flat={flat}
          key={tag}
          value={tag}
          onChange={(t) => onChange(replaceCharacter(value, i, t))}
          installedLoras={installedLoras}
          rejectedLoras={rejectedLoras}
          taken={value}
          outfit={outfits?.[tag]}
          onOutfit={onOutfit && ((p) => onOutfit(tag, p))}
          prompt={prompt}
          onPrompt={onPrompt}
          off={onIdentityOff && { tags: identityOff?.[tag] ?? [], toggle: (t) => onIdentityOff(tag, t) }}
          loraSwitch={onLoraOff && { off: !!loraOff?.includes(tag), toggle: () => onLoraOff(tag) }}
          loraBlocked={loraBlocked}
          base={base}
        />
      ))}
      {(adding || flat) && value.length < MAX_CHARACTERS && (
        <CharacterRow flat={flat}
          value={null}
          onChange={(t) => t && add(t)}
          installedLoras={installedLoras}
          rejectedLoras={rejectedLoras}
          open={adding}
          onPickerClose={onAdded}
          taken={value}
        />
      )}
    </div>
  );
}
