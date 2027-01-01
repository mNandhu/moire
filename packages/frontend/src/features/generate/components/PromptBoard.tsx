import { plural } from "@/lib/format";
import { FlatLayers } from "./LayerFrame";
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FoldChevron } from "@/components/ui/Disclosure";
import { SMALL } from "@/lib/screen";
import {
  BOXES,
  hasPerson,
  ADDABLE,
  groupByBox,
  coversOf,
  isClearable,
  liveStrikes,
  placeTerms,
  rankOptions,
  repeatedTags,
  tagOf,
  termsOf,
  type BoardLayer,
  type BoxKey,
  type Placed,
} from "@/features/generate/lib/promptBoard";
import { appendPiece, appendTag, promptTerms, removeTerms, replaceName, retypeTerm } from "@/features/generate/lib/prompt/promptOutline";
import { useBoardOffers, useTagPlaces } from "@/features/generate/lib/queries";
import { useBoilerplate } from "@/features/tags/lib/settingsQueries";
import { useTagDescriptions } from "@/features/tags/lib/queries";
import { useTagCovers } from "@/features/tags/lib/tagSamples";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import type { TagPlaces } from "@/features/generate/lib/queries";
import { useLocalPref } from "@/hooks/useLocalPref";
import { descriptionKey, formatTag } from "@/features/tags/lib/tags";
import { useToast } from "@/components/ui/Toasts";
import { cn } from "@/lib/cn";
import { inDialog } from "@/lib/dom";
import { GENERATE } from "@/lib/shortcuts";
import { useHotkeys } from "@/hooks/useHotkeys";
import { Search } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { TagFindField, useTagFind } from "@/features/tags/components/TagFind";
import { TagFinding } from "@/features/generate/components/board/finding";
import { GroupBox } from "@/features/generate/components/board/GroupBox";

export type { BoardLayer, BoxKey } from "@/features/generate/lib/promptBoard";

// Per viewer: whether the board is folded away. Until they choose, a phone
// starts folded: one box per part, stacked, is a long scroll of empty slots.
const FOLD_KEY = "moire.generate.boardFolded";
function phoneWidth(): boolean {
  return window.matchMedia?.(SMALL).matches ?? false;
}
const NO_OPTIONS: TagSuggestion[] = [];

/**
 * Generate's Prompt as a board under its text: each tag in the part of the
 * scene it sets (from the tag groups and Danbooru's list), so a tag that
 * pulls the picture the wrong way, or a part left unsaid, shows. Each box
 * takes more tags (suggesting its own), each tag comes out with its x, and
 * an alias can be swapped for its tag. The text stays the one source:
 * every change is an edit to it.
 */
export function PromptBoard({
  prompt,
  onPrompt,
  layers,
  pool,
  glow,
  onPlaces,
  wide,
}: {
  prompt: string;
  onPrompt: (v: string) => void;
  layers: readonly BoardLayer[];
  /** Library tags with their image counts. */
  pool: readonly TagSuggestion[];
  /** A box to light up once, when the app just wrote its tags (a new key
   * replays it). */
  glow?: { key: number; box: BoxKey } | null;
  /** Where each tag goes, as the board read it (the Prompt card's alias swap). */
  onPlaces?: (names: TagPlaces["names"] | undefined) => void;
  /** Across the prompt's column and the settings': more boxes a row. */
  wide?: boolean;
}) {
  const boilerplate = useBoilerplate();
  const { push } = useToast();
  const { data: descriptions } = useTagDescriptions();
  const describe = useCallback((id: string) => descriptions?.[descriptionKey(id)], [descriptions]);
  const latest = useRef(prompt);
  latest.current = prompt;
  const terms = useMemo(() => promptTerms(prompt), [prompt]);
  // The page rebuilds `layers` every render; parse them again only when
  // what they say changes.
  const layersKey = layers
    .map((l) => [l.key, l.label, l.character?.thumb_url ?? "", l.text ?? "", ...(l.tags ?? []).map((t) => `${t.tag}${t.dropped ? "-" : ""}`)].join("\u0000"))
    .join("\u0001");
  const layerTerms = useMemo(
    () => layers.map((l) => ({ layer: l, terms: termsOf(l) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layersKey],
  );
  const names = useMemo(
    () => [...terms, ...layerTerms.flatMap((l) => l.terms)].filter((t) => t.kind === "tag").map((t) => t.name),
    [terms, layerTerms],
  );
  const { data: places, isError: unplaced } = useTagPlaces(names);
  useEffect(() => onPlaces?.(places?.names), [onPlaces, places]);
  const { mine, theirs, repeats } = useMemo(() => {
    const mine = placeTerms(terms, places?.names, boilerplate);
    const theirs = layerTerms.map((l) => ({ layer: l.layer, terms: placeTerms(l.terms, places?.names, boilerplate) }));
    const repeats = repeatedTags(mine, theirs);
    return { mine, theirs, repeats };
  }, [terms, layerTerms, places, boilerplate]);
  const counts = useMemo(() => new Map(pool.map((t) => [t._id, t.count])), [pool]);

  const [opened, setOpened] = useState(false);
  const [phoneStart] = useState(phoneWidth);
  const flat = useContext(FlatLayers);
  const [collapsed, setFold] = useLocalPref(FOLD_KEY, phoneStart);
  const root = useRef<HTMLDivElement>(null);
  // Found in a folded board: it stays open for what Enter started there.
  const find = useTagFind(root, { onAct: () => { if (!flat && collapsed) setFold(false); } });
  const finding = find.typed !== null;
  useHotkeys([{ ...GENERATE.findTag, match: (e) => GENERATE.findTag.keys.includes(e.key) && !inDialog(e.target), run: (e) => { e.preventDefault(); find.open(); } }]);
  const folded = !flat && collapsed && !finding;
  const { data: offers } = useBoardOffers({ enabled: opened, list: places?.list });
  const thumbOf = useTagCovers(opened);
  const present = useMemo(() => new Set(mine.flatMap((t) => [t.name, tagOf(t)])), [mine]);
  // Each box's suggestions: the library's most used first, then Danbooru's.
  const options = useMemo(() => rankOptions(offers, present, counts), [offers, present, counts]);

  const add = (typed: string) => {
    // What was typed, read as a prompt piece: emphasis or a weight stays as
    // written.
    const t = promptTerms(typed)[0];
    if (!t || t.kind !== "tag") return;
    if (present.has(t.name) || present.has(places?.names[t.name]?.alias_of ?? "")) return;
    // Brackets or a `:weight` around the name; not a joiner or a full stop.
    const wrapped = /[()[\]{}:]/.test(typed.slice(t.start, t.nameStart) + typed.slice(t.nameEnd, t.end));
    onPrompt(wrapped ? appendPiece(prompt, typed.trim()) : appendTag(prompt, t.name));
  };
  const remove = (t: Placed) => onPrompt(removeTerms(prompt, [t]));
  // The tag already in the prompt: the alias only goes.
  const hasTag = (t: Placed) => mine.some((o) => o !== t && o.start !== t.start && tagOf(o) === t.place?.alias_of);
  const swapOf = (t: Placed) => {
    const tag = t.place?.alias_of;
    if (!tag) return undefined;
    return hasTag(t)
      ? { label: "Remove duplicate", run: () => onPrompt(removeTerms(prompt, [t])) }
      : { label: `Use ${formatTag(tag)}`, run: () => onPrompt(replaceName(prompt, t, tag)) };
  };

  const byBox = groupByBox(mine);
  // Clear: this box's Prompt tags come out (together, so a group whose
  // members all go goes whole) and every layer tag still on is struck for
  // this batch.
  const live = (k: BoxKey) => liveStrikes(theirs, k);
  const clearable = (k: BoxKey) => isClearable(k, byBox, theirs);
  const clear = (k: BoxKey, label: string) => {
    const text = removeTerms(prompt, byBox.get(k) ?? []);
    if (text !== prompt) onPrompt(text);
    const undos = live(k).flatMap((l) => (l.tags.length && l.layer.onStrike ? [l.layer.onStrike(l.tags)] : []));
    const before = prompt;
    push(`Cleared ${label}`, {
      action: {
        label: "Undo",
        onClick: () => {
          // Text typed since stays: only an untouched prompt is put back.
          if (text !== before && latest.current === text) onPrompt(before);
          for (const undo of undos) undo();
        },
      },
    });
  };
  const box = (k: BoxKey, label: string, tone?: string) => (
    <GroupBox
      key={k}
      label={label}
      box={k}
      terms={byBox.get(k) ?? []}
      covers={k === "unknown" || k === "library" ? [] : coversOf(theirs, k)}
      counts={counts}
      repeats={repeats}
      options={(ADDABLE.has(k) && options.get(k)) || NO_OPTIONS}
      thumbOf={thumbOf}
      onOpen={() => setOpened(true)}
      onAdd={add}
      onRemove={remove}
      canRetype={(t) => !!t.place || unplaced}
      onRetype={(t, typed) => onPrompt(retypeTerm(prompt, t, typed))}
      pool={pool}
      swapOf={swapOf}
      onClear={clearable(k) ? () => clear(k, label) : undefined}
      tone={tone}
      describe={describe}
      glow={glow?.box === k ? glow.key : undefined}
      missing={missing.some((b) => b.key === k)}
    />
  );
  const unknown = byBox.get("unknown")?.length ?? 0;
  const library = byBox.get("library")?.length ?? 0;
  const shown = BOXES.filter((b) => b.expected || b.always || byBox.has(b.key) || theirs.some((l) => l.terms.some((t) => t.box === b.key)));
  // LoRAs are picked, not written: one is here only as a tag typed in a text.
  const typedLora = [...mine, ...theirs.flatMap((l) => l.terms)].some((t) => t.kind === "lora");
  // A fresh prompt isn't a list of gaps: parts are called missing once
  // there's something to go on.
  const blank = !mine.length && !theirs.some((l) => l.terms.some((t) => !t.dropped));
  const person = hasPerson(mine, theirs);
  const missing = blank ? [] : BOXES.filter(
    (b) => (b.expected === "any" || (b.expected === "person" && person)) && !byBox.has(b.key) && !theirs.some((l) => l.terms.some((t) => t.box === b.key && !t.dropped && !t.self)),
  );
  return (
    <div ref={root} className="mt-3" aria-label="Prompt board" data-part-board>
      <div className="flex items-center gap-2">
      {flat ? <h4 className="text-xs font-medium text-muted">Tags by part</h4> : <button
        type="button"
        aria-expanded={!folded}
        // Kept in the finder's field: leaving it empty closes it, which would
        // fold the board under the click.
        onMouseDown={(e) => { if (finding) e.preventDefault(); }}
        onClick={() => {
          setFold(!folded);
          if (finding) find.close();
        }}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-xs text-muted hover:text-neutral-100"
      >
        <FoldChevron open={!folded} className="text-inherit" />
        <span className="shrink-0 whitespace-nowrap font-medium">Tags by part</span>
        {folded && (
          <span className="flex min-w-0 items-center gap-2 truncate text-faint">
            <span>
              {plural(mine.length, "tag")}
            </span>
            {unknown > 0 && <span className="text-red-300">{unknown} not known</span>}
            {library > 0 && <span className="text-amber-300">{library} only in your library</span>}
            {missing.length > 0 && <span className="truncate">{missing.length > 2 ? `${missing.length} parts missing` : `Missing ${missing.map((b) => b.label).join(", ")}`}</span>}
          </span>
        )}
      </button>}
      {!finding && (mine.length > 0 || theirs.some((l) => l.terms.length > 0)) && (
        <Tooltip bubble content="Find a tag (/)" className="ml-auto">
          <button type="button" aria-label="Find a tag" onClick={() => find.open()} className="grid h-7 w-7 place-items-center rounded text-muted hover:bg-white/10 hover:text-neutral-100">
            <Search size={14} />
          </button>
        </Tooltip>
      )}
      </div>
      <TagFindField find={find} className="mt-1.5" />
      {!folded && (
        <TagFinding.Provider value={find.typed?.trim() ?? ""}>
        <div className="mt-1.5 space-y-2">
          {unknown > 0 && box("unknown", `Not a known tag (${unknown})`, "border-red-500/40 bg-red-500/5")}
          {library > 0 && box("library", `Only in your library (${library})`, "border-amber-500/40 bg-amber-500/5")}
          <div className={cn("grid gap-2", wide ? "grid-cols-3 min-[2200px]:grid-cols-4" : "sm:grid-cols-2")}>{shown.map((b) => box(b.key, b.key === "resources" && !typedLora ? "Embeddings" : b.label))}</div>
        </div>
        </TagFinding.Provider>
      )}
    </div>
  );
}

