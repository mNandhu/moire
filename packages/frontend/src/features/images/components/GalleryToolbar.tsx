import { useEffect, useMemo, useRef, type Dispatch, type Ref, type SetStateAction } from "react";
import {
  Check,
  CheckSquare,
  Dices,
  Filter,
  Layers,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Sparkles,
  Square,
  Tags,
} from "lucide-react";
import type { Filters } from "@/features/images/lib/imageFilter";
import { keepOrder, searchTerms, withSearchTerms } from "@/features/tags/lib/searchTerms";
import type { FilterOptions } from "@/features/images/hooks/useFilterOptions";
import { Button } from "@/components/ui/Button";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Tooltip } from "@/components/ui/Tooltip";
import { SortControl, SORT_OPTIONS } from "./SortControl";
import { TagSearchInput } from "@/features/tags/components/TagSearchInput";

const CHIP_ORDER_KEY = "moire.gallery.chipOrder";

/** The chip order this tab last showed, if any. */
function savedChipOrder(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(CHIP_ORDER_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The gallery header's control row: filter toggle, search, sort, grouping
 * and selection (folded into one menu on phones), and the selection's actions.
 */
export function GalleryToolbar({
  filters,
  setFilters,
  filtersOpen,
  setFiltersOpen,
  filterCount,
  filterButtonRef,
  searchInputRef,
  onSearchFocus,
  options,
  grouped,
  groupOn,
  onToggleGroup,
  selection,
  selectionMode,
  setSelectionMode,
  selectionActive,
  selectAll,
  selectingAll,
  onEditTags,
  runBulkTag,
  runBulkQuarantine,
  onLucky,
  luckyBusy,
  onReshuffle,
  reshuffling,
}: {
  filters: Filters;
  setFilters: (f: Filters) => void;
  filtersOpen: boolean;
  setFiltersOpen: Dispatch<SetStateAction<boolean>>;
  /** Active filter chips, counted on the filter button. */
  filterCount: number;
  filterButtonRef: Ref<HTMLButtonElement>;
  searchInputRef: Ref<HTMLInputElement>;
  /** The search box got focus. */
  onSearchFocus: () => void;
  options: Pick<
    FilterOptions,
    "tagOptions" | "resourceSuggestions" | "knownOutfits" | "searchCharacters" | "searchLibraries" | "searchContext"
  >;
  /** The gallery shows batches, not images (no Select all there). */
  grouped: boolean;
  /** The grouping setting the toggle shows: on inside one batch's members too. */
  groupOn: boolean;
  onToggleGroup: () => void;
  selection: Set<string>;
  selectionMode: boolean;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  selectionActive: boolean;
  selectAll: () => Promise<void>;
  selectingAll: boolean;
  onEditTags: () => void;
  runBulkTag: (ids: string[]) => Promise<void>;
  runBulkQuarantine: (ids: string[], next: boolean) => Promise<void>;
  /** Open a random image the filter matches. */
  onLucky: () => void;
  luckyBusy: boolean;
  /** Re-roll the shuffled order (shown while the gallery is shuffled). */
  onReshuffle: () => void;
  reshuffling: boolean;
}) {
  const { tagOptions, resourceSuggestions, knownOutfits, searchCharacters, searchLibraries, searchContext } = options;
  const gallery = useMemo(
    () => ({ characters: searchCharacters, libraries: searchLibraries, quarantined: filters.quarantined }),
    [searchCharacters, searchLibraries, filters.quarantined],
  );
  // The chips in the order they were added (the filter groups them by kind),
  // kept for the tab's session so a reload doesn't regroup them.
  const chipOrder = useRef<string[] | null>(null);
  chipOrder.current ??= savedChipOrder();
  const terms = keepOrder(chipOrder.current, searchTerms(filters, knownOutfits));
  chipOrder.current = terms;
  const termsKey = JSON.stringify(terms);
  useEffect(() => {
    try {
      sessionStorage.setItem(CHIP_ORDER_KEY, termsKey);
    } catch {
      // Storage full or off: the order just won't outlive a reload.
    }
  }, [termsKey]);
  // Grouping and selection, one definition for the phone menu and the
  // desktop buttons: the same name, icon and on/off state in both.
  const toggles = [
    {
      key: "group",
      label: "Group batches",
      short: "Group",
      tip: "Group batches (same prompt + workflow)",
      Icon: Layers,
      on: groupOn,
      // Its name stays put, so it says on/off as a press; Select's name changes.
      pressed: groupOn as boolean | undefined,
      toggle: onToggleGroup,
    },
    {
      key: "select",
      label: selectionMode ? "Done selecting" : "Select images",
      short: selectionMode ? "Done" : "Select",
      tip: selectionMode ? "Done selecting" : "Select (S)",
      Icon: selectionMode ? CheckSquare : Square,
      on: selectionMode,
      pressed: undefined,
      toggle: () => setSelectionMode((v) => !v),
    },
  ];
  // One-off actions beside the order, in the phone menu and as buttons.
  const actions = [
    ...(filters.sort === "shuffle"
      ? [
          {
            key: "reshuffle",
            label: "Reshuffle",
            Icon: RefreshCw,
            busy: reshuffling,
            run: onReshuffle,
          },
        ]
      : []),
    {
      key: "lucky",
      label: "Random image",
      tip: "Random image (R)",
      Icon: Dices,
      busy: luckyBusy,
      run: onLucky,
    },
  ];
  return (
    <div className="flex flex-wrap md:flex-nowrap items-center gap-2">
      <Button
        ref={filterButtonRef}
        size="icon"
        variant="secondary"
        active={filtersOpen || filterCount > 0}
        onClick={() => setFiltersOpen((v) => !v)}
        aria-label={filtersOpen ? "Hide filters" : "Show filters"}
        className="relative"
      >
        <Filter size={18} />
        {filterCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-500 text-white text-2xs font-semibold leading-[18px] tabular-nums">
            {filterCount}
          </span>
        )}
      </Button>
      <div className="flex-1 min-w-0">
        <TagSearchInput
          ref={searchInputRef}
          value={terms}
          onChange={(terms) => setFilters(withSearchTerms(filters, terms, searchContext))}
          suggestions={tagOptions}
          resources={resourceSuggestions}
          gallery={gallery}
          placeholder="Search tags, characters, files, libraries…"
          onFocus={onSearchFocus}
        />
      </div>
      {/* Phones: sort, grouping and selection fold into one menu so the
          search keeps the row. */}
      <div className="md:hidden">
        <DropdownMenu
          aria-label="View options"
          icon={<SlidersHorizontal size={18} />}
          items={[
            ...SORT_OPTIONS.map((o) => ({
              group: "Sort",
              label: o.hint,
              icon: <o.icon size={15} />,
              hint: filters.sort === o.value ? <Check size={15} /> : undefined,
              onClick: () => setFilters({ ...filters, sort: o.value }),
            })),
            ...actions.map((a) => ({
              group: "Sort",
              label: a.label,
              icon: <a.Icon size={15} />,
              onClick: a.run,
            })),
            ...toggles.map((t) => ({
              group: "View",
              label: t.label,
              icon: <t.Icon size={15} />,
              hint: t.pressed ? <Check size={15} /> : undefined,
              onClick: t.toggle,
            })),
          ]}
        />
      </div>
      <div className="hidden md:flex items-center gap-2">
      <SortControl
        value={filters.sort}
        onChange={(sort) => setFilters({ ...filters, sort })}
        onReshuffle={onReshuffle}
        reshuffling={reshuffling}
      />
      {/* Reshuffle lives in the sort control on wider screens. */}
      {actions.filter((a) => a.key !== "reshuffle").map((a) => (
        <Tooltip key={a.key} content={a.tip ?? a.label} bubble>
          <Button
            size="icon"
            variant="secondary"
            onClick={a.run}
            disabled={a.busy}
            aria-label={a.label}
          >
            <a.Icon size={18} />
          </Button>
        </Tooltip>
      ))}
      {toggles.map((t) => (
        <Tooltip key={t.key} content={t.tip} bubble>
          <Button
            size="icon"
            variant="secondary"
            active={t.on}
            aria-pressed={t.pressed}
            onClick={t.toggle}
            aria-label={t.label}
            className="xl:w-auto xl:px-3 xl:gap-2"
          >
            <t.Icon size={18} />
            <span className="hidden xl:inline">{t.short}</span>
          </Button>
        </Tooltip>
      ))}
      </div>
      {selectionMode && (
      <div className="w-full md:w-auto flex items-center gap-2">
      <Button
        variant="secondary"
        className="md:hidden"
        onClick={() => setSelectionMode(false)}
      >
        Done
      </Button>
      {!grouped && (
        <Button
          variant="secondary"
          onClick={() => void selectAll()}
          disabled={selectingAll}
        >
          {selectingAll ? "Selecting…" : "Select all"}
        </Button>
      )}
      {selectionActive && (
        <DropdownMenu
          label={<>{selection.size} selected</>}
          items={[
            {
              label: "Edit tags",
              icon: <Tags size={15} />,
              onClick: onEditTags,
            },
            {
              label: "AI tag",
              icon: <Sparkles size={15} />,
              onClick: () => void runBulkTag(Array.from(selection)),
            },
            {
              // Mirrors single-image triage: the default feed quarantines,
              // the quarantined view restores.
              label: filters.quarantined ? "Restore" : "Quarantine",
              icon: filters.quarantined ? (
                <ShieldCheck size={15} />
              ) : (
                <ShieldOff size={15} />
              ),
              variant: filters.quarantined ? "default" : "danger",
              onClick: () =>
                void runBulkQuarantine(
                  Array.from(selection),
                  !filters.quarantined,
                ),
            },
          ]}
        />
      )}
      </div>
      )}
    </div>
  );
}
