import { plural } from "@/lib/format";
import { useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Shirt } from "lucide-react";
import { Picker, type PickerOption } from "@/components/ui/Picker";
import { cn } from "@/lib/cn";
import {
  DEFAULT_OUTFIT,
  useOutfits,
  useStarterOutfits,
  type Outfit,
} from "@/features/generate/lib/generate";
import { displayName } from "@/features/characters/lib/character";
import { pickOf, toggleWorn, addWorn, outfitsHref, type OutfitPick } from "@/features/characters/lib/outfit";
import { useCharacterOutfits } from "@/features/characters/hooks/useOutfitData";
import { useCharacterLookup } from "@/features/characters/lib/queries";
import { useTagFacets } from "@/features/tags/lib/queries";
import { TagAddInput } from "@/features/tags/components/TagAddInput";
import { TagPill } from "@/features/generate/components/TagPill";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";

const NO_OUTFIT = "\u0000none";

/** An outfit's thumbnail; a quiet shirt where it has none. */
export function OutfitThumb({ url, className }: { url: string | null; className?: string }) {
  return url ? (
    <img src={url} alt="" loading="lazy" className={cn("shrink-0 rounded object-cover", className)} />
  ) : (
    <span className={cn("grid shrink-0 place-items-center rounded bg-raised text-faint", className)}>
      <Shirt size={12} />
    </span>
  );
}

function option(o: Outfit, group: string): PickerOption {
  return {
    value: o._id,
    label: o.name,
    group,
    hint: plural(o.tags.length, "tag"),
    keywords: o.tags.map((t) => t.tag).join(" "),
    icon: <OutfitThumb url={o.thumb_url} className={cn("h-7 w-5", o._id === DEFAULT_OUTFIT && "outline-dashed outline-1 outline-line-strong")} />,
  };
}

/** A starter's heading in the picker: "Starter: School". */
const starterGroup = (category: string | undefined): string => {
  const c = category || "other";
  return `Starter: ${c.charAt(0).toUpperCase()}${c.slice(1)}`;
};

/** What one character wears: Default, their own outfits, the shared ones
 * (the ones they have worn first), then every other character's, each under
 * "For" its owner (series too, so two Rins stay apart), then the starter
 * outfits by category, or nothing. The closed button shows the pick's
 * thumbnail. */
export function OutfitPicker({
  character,
  value,
  onChange,
  className,
}: {
  character: string;
  value: OutfitPick | undefined;
  onChange: (pick: OutfitPick | null) => void;
  className?: string;
}) {
  const { def, own, shared, unworn } = useCharacterOutfits(character);
  const { data: everyone } = useOutfits();
  const { data: starters } = useStarterOutfits(character);
  const lookup = useCharacterLookup();
  const others = useMemo(() => {
    const listed = new Set([...own, ...shared, ...unworn].map((o) => o._id));
    const owner = (o: Outfit) => {
      const { name, series } = displayName(lookup.get(o.character) ?? { tag: o.character });
      return `For ${series ? `${name} (${series})` : name}`;
    };
    return (everyone ?? [])
      .filter((o) => !listed.has(o._id) && !o.shared && o.character !== character)
      .map((o) => ({ o, owner: owner(o) }))
      // By owner then tag, so one owner's outfits sit under one heading.
      .sort((a, b) => a.owner.localeCompare(b.owner) || a.o.character.localeCompare(b.o.character) || a.o.name.localeCompare(b.o.name));
  }, [everyone, lookup, character, own, shared, unworn]);
  const all = [...(def ? [def] : []), ...own, ...shared, ...unworn, ...others.map((x) => x.o), ...(starters ?? [])];
  const options: PickerOption[] = [
    { value: NO_OUTFIT, label: "Not set" },
    ...(def ? [option(def, "Usual clothes")] : []),
    ...own.map((o) => option(o, "Their outfits")),
    ...[...shared, ...unworn].map((o) => option(o, "Shared")),
    ...others.map(({ o, owner }) => option(o, owner)),
    ...(starters ?? []).map((o) => option(o, starterGroup(o.category))),
  ];
  const thumb = value ? (all.find((o) => o._id === value.id)?.thumb_url ?? null) : null;
  return (
    <Picker
      value={value?.id ?? NO_OUTFIT}
      options={options}
      aria-label="Outfit"
      className={className}
      onChange={(v) => {
        if (v === NO_OUTFIT) return onChange(null);
        const o = all.find((x) => x._id === v);
        if (o) onChange(pickOf(o));
      }}
      footer={
        <Link to={outfitsHref(character)} className="block px-3 py-2 text-xs text-muted hover:text-neutral-100">
          Manage outfits
        </Link>
      }
      trigger={() => (
        <span
          className={cn(
            "group/outfit -mx-1 inline-flex max-w-[calc(100%+0.5rem)] items-center gap-2.5 rounded-md px-1 py-0.5 text-sm hover:bg-line/60",
            value ? "font-medium text-neutral-100" : "text-muted",
          )}
        >
          {/* As wide as the character's avatar above, so the names line up. */}
          <span className="flex w-7 shrink-0 justify-center">
            {value ? (
              <OutfitThumb
                url={thumb}
                className={cn("h-7 w-5", value.id === DEFAULT_OUTFIT && "outline-dashed outline-1 outline-line-strong")}
              />
            ) : (
              <Shirt size={14} className="text-faint" />
            )}
          </span>
          <span className="min-w-0 max-w-[14rem] truncate">{value ? value.name : "Not set"}</span>
          <ChevronDown size={13} className="text-faint opacity-0 transition-opacity group-hover/outfit:opacity-100" />
        </span>
      )}
    />
  );
}

/**
 * Type a tag to add to an outfit: library tags as suggestions, attire ones
 * first. Free text is allowed (Enter takes it as typed).
 */
export function AttireTagInput({
  onAdd,
  taken,
  className,
}: {
  onAdd: (tag: string) => void;
  taken: ReadonlySet<string>;
  className?: string;
}) {
  const { data: facets } = useTagFacets();
  // Stable while the facets are, so TagAddInput's ranked matches stay memoised.
  const worn = useCallback((id: string) => facets?.[id.toLowerCase()] === "outfit", [facets]);
  const rank = useCallback(
    (ranked: TagSuggestion[]) => [...ranked.filter((m) => worn(m._id)), ...ranked.filter((m) => !worn(m._id))],
    [worn],
  );
  const noteOf = useCallback((id: string) => (worn(id) ? "attire" : null), [worn]);
  return (
    <TagAddInput
      ariaLabel="Add outfit tag"
      onAdd={onAdd}
      taken={taken}
      className={className}
      rank={rank}
      noteOf={noteOf}
    />
  );
}

/** The picked outfit's chips in the composer: edits apply to this batch. */
export function OutfitChips({
  pick,
  groups,
  onChange,
}: {
  pick: OutfitPick;
  /** Attire group per tag, where the outfit list knows it. */
  /** Keyed by tag; the attire map's entries are lowercased. */
  groups: ReadonlyMap<string, string | null>;
  onChange: (p: OutfitPick) => void;
}) {
  const struck = new Set(pick.dropped);
  const taken = useMemo(() => new Set(pick.tags), [pick.tags]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {pick.tags.map((tag) => (
        <TagPill
          key={tag}
          tag={tag}
          group={groups.get(tag) ?? groups.get(tag.toLowerCase())}
          struck={struck.has(tag)}
          onToggle={() => onChange(toggleWorn(pick, tag))}
        />
      ))}
      <AttireTagInput taken={taken} onAdd={(tag) => onChange(addWorn(pick, tag))} />
    </div>
  );
}
