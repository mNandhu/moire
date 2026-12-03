import {
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { X, Search } from "lucide-react";
import { ANY_PREFIX, formatSearchTag, tagName } from "@/features/tags/lib/tags";
import { groupLabel, groupOf } from "@/features/tags/lib/tagGroups";
import { useTagGroups } from "@/features/tags/lib/queries";
import { TagSuggestList } from "./TagSuggestList";
import { resourceLabel, sourceOf, type TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { useDismiss } from "@/hooks/useDismiss";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import { useLocalPref } from "@/hooks/useLocalPref";
import { imageNameSearchQuery, promptSearchQuery } from "@/features/images/lib/queries";
import { GALLERY } from "@/lib/shortcuts";
import {
  bySource,
  enterRow,
  gallerySuggestions,
  serverQuery,
  typedPattern,
  type SearchCharacter,
  type SearchLibrary,
} from "@/features/images/lib/gallerySearch";


type Props = {
  /** Selected tag ids (the chips). */
  value: string[];
  /** Called with the next set of selected tag ids. */
  onChange: (tags: string[]) => void;
  /** Source tags to autocomplete against, with image counts. */
  suggestions: TagSuggestion[];
  /** Loras and embeddings to offer too (ids `lora:name`, `embedding:name`). */
  resources?: TagSuggestion[];
  /** The gallery's search: characters and libraries offered too, files
   * found by name, tags by partial match, each row saying what it is
   * (`gallerySuggestions`). */
  gallery?: {
    characters: readonly SearchCharacter[];
    libraries: readonly SearchLibrary[];
    /** The Quarantined view: the prompt row looks in it instead. */
    quarantined?: boolean;
  };
  placeholder?: string;
  /** The box got focus (the gallery loads what only the search needs). */
  onFocus?: () => void;
};

const NO_RESOURCES: TagSuggestion[] = [];

/**
 * Tag search box: selected tags render as removable chips, and typing fuzzy-
 * matches the known tags into an autocomplete dropdown (each row showing the
 * tag's image count). Enter / click adds the highlighted suggestion; a tag not
 * in the list can still be added by typing it and pressing Enter. Backspace on
 * an empty input removes the last chip.
 */
export const TagSearchInput = forwardRef<HTMLInputElement, Props>(
  function TagSearchInput({ value, onChange, suggestions, resources, gallery, placeholder, onFocus }, ref) {
    const [text, setText] = useState("");
    const [open, setOpen] = useState(false);

    const inputRef = useRef<HTMLInputElement | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);

    const selected = useMemo(() => new Set(value), [value]);
    const { data: tagGroups } = useTagGroups({ enabled: !!gallery && value.length > 0 });
    // Fuzzy matches for the current text, excluding already-selected tags.
    const pool = useMemo(
      () => suggestions.filter((s) => !selected.has(s._id)),
      [suggestions, selected],
    );
    const resourcePool = useMemo(
      () => (resources ?? []).filter((s) => !selected.has(s._id)),
      [resources, selected],
    );
    const plain = useTagMatches(text, pool, gallery ? NO_RESOURCES : resourcePool);
    // The gallery's file names are the server's to search, once typing pauses.
    const fileText = gallery ? serverQuery(text, "file") : null;
    const asked = useDebouncedValue(fileText, 200);
    const { data: fileHits } = useQuery({
      ...imageNameSearchQuery(asked ?? ""),
      enabled: !!asked,
      placeholderData: keepPreviousData,
    });
    const files = asked && asked === fileText ? fileHits : undefined;
    // And prompts holding the text.
    const promptText = gallery ? serverQuery(text, "promptText") : null;
    const askedPrompt = useDebouncedValue(promptText, 200);
    const { data: promptHits } = useQuery({
      ...promptSearchQuery(askedPrompt ?? "", gallery?.quarantined),
      enabled: !!askedPrompt,
      placeholderData: keepPreviousData,
    });
    const prompts = askedPrompt && askedPrompt === promptText ? promptHits : undefined;
    const matches = useMemo(
      () =>
        gallery
          ? gallerySuggestions(text, {
              tagRows: plain,
              tags: suggestions,
              resources: resources ?? NO_RESOURCES,
              characters: gallery.characters,
              libraries: gallery.libraries,
              files,
              prompts,
              selected,
            })
          : plain,
      [gallery, text, plain, suggestions, resources, files, prompts, selected],
    );

    // The gallery's rows sit under a header per source, each foldable; a
    // folded section's rows leave the list the keys walk.
    const [folded, setFolded] = useLocalPref<string[]>("moire.gallery.searchFolded", []);
    const grouped = useMemo(() => (gallery ? bySource(matches) : null), [gallery, matches]);
    const shown = useMemo(
      () => (grouped ? grouped.rows.filter((r) => !folded.includes(sourceOf(r))) : matches),
      [grouped, folded, matches],
    );
    const showDropdown = open && matches.length > 0;

    const addTag = (tag: string) => {
      const t = tag.trim();
      if (!t || selected.has(t)) {
        setText("");
        return;
      }
      onChange([...value, t]);
      setText("");
    };

    const removeTag = (tag: string) =>
      onChange(value.filter((t) => t !== tag));

    // Keep the active row in range whenever the text changes.
    const nav = useSuggestNav({
      matches: shown,
      open: showDropdown,
      onPick: (s) => addTag(s._id),
      onClose: () => setOpen(false),
      resetKey: `${text}\n${folded.join("\n")}`,
      start: gallery ? enterRow(text, shown) : 0,
    });

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Shift+Enter: every tag holding the text, whatever is highlighted.
      if (gallery && e.shiftKey && GALLERY.searchTyped.keys.includes(e.key) && !e.nativeEvent.isComposing) {
        const pattern = typedPattern(text, matches);
        if (pattern) {
          e.preventDefault();
          addTag(pattern);
          nav.reset();
          return;
        }
      }
      if (nav.onKeyDown(e)) return;
      if (e.key === "Enter" || e.key === ",") {
        // Comma commits too, so old comma-separated muscle memory works.
        e.preventDefault();
        if (text.trim()) addTag(text);
      } else if (e.key === "Backspace" && !text && value.length) {
        removeTag(value[value.length - 1]);
      }
    };

    // Close the dropdown on an outside press (Escape is the list's, above).
    useDismiss(wrapRef, () => setOpen(false), open, { escape: false });

    return (
      <div ref={wrapRef} className="relative">
        <div
          className="flex flex-wrap items-center gap-1.5 w-full rounded-lg bg-neutral-950/70 border border-neutral-800 px-2 py-1.5 text-sm focus-within:border-brand-600/60 transition-colors cursor-text"
          onClick={() => inputRef.current?.focus()}
        >
          <Search size={16} className="text-faint ml-1 shrink-0" />
          {value.map((tag) => {
            const resource = resourceLabel(tag, { patterns: !!gallery });
            const name = resource?.name ?? formatSearchTag(tag);
            // A plain tag says its tag group (Attire, Hair color...) instead.
            const group = !resource && gallery ? groupOf(tagGroups, tagName(tag.startsWith(ANY_PREFIX) ? tag.slice(ANY_PREFIX.length) : tag)) : null;
            return (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-md bg-brand-900/30 border border-brand-700/60 pl-2 pr-1 py-0.5 text-brand-100"
              >
                {resource && <span className="text-2xs uppercase tracking-wide text-brand-300">{resource.kind}</span>}
                {group && (
                  <span className="text-2xs uppercase tracking-wide text-faint truncate max-w-[8rem]">{groupLabel(group)}</span>
                )}
                <span className="truncate max-w-[12rem]">{name}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeTag(tag);
                  }}
                  className="rounded hover:bg-brand-700/40 p-0.5 text-brand-300 hover:text-brand-100"
                  aria-label={`Remove ${name}`}
                >
                  <X size={13} />
                </button>
              </span>
            );
          })}
          <input
            ref={inputRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
            }}
            onFocus={() => {
              setOpen(true);
              onFocus?.();
            }}
            onKeyDown={onKeyDown}
            placeholder={value.length ? "" : (placeholder ?? "Search tags…")}
            className="flex-1 min-w-[4rem] bg-transparent px-1 py-0.5 text-neutral-100 placeholder:text-faint outline-none focus-visible:shadow-none"
            {...nav.ariaProps}
          />
        </div>

        {showDropdown && (
          <TagSuggestList
            matches={shown}
            active={nav.active}
            onActive={nav.setActive}
            onPick={(s) => addTag(s._id)}
            sections={
              grouped
                ? {
                    list: grouped.sections,
                    folded,
                    onToggle: (source) =>
                      setFolded((f) => (f.includes(source) ? f.filter((x) => x !== source) : [...f, source])),
                  }
                : undefined
            }
          />
        )}
      </div>
    );
  },
);
