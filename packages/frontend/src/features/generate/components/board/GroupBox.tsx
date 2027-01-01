import { FlatLayers } from "../LayerFrame";
import { useContext, useMemo, useRef, useState } from "react";
import { Eraser } from "lucide-react";
import { cn } from "@/lib/cn";
import { fuzzyRank } from "@/lib/fuzzy";
import { ADDABLE, PROMPT_LABEL, repeatText, type BoxKey, type Cover, type Placed } from "@/features/generate/lib/promptBoard";
import { useDropSide } from "@/features/generate/hooks/useDropSide";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { Chip, CoverRow } from "./Chip";
import { ChipEditor } from "./ChipEditor";
import { Tooltip } from "@/components/ui/Tooltip";

const LIST_ROWS = 40;
// TagSuggestList's own max-h-72, and about one row's height with its padding
// (a described row adds its description's two clamped lines).
const LIST_HEIGHT = 288;
const ROW_HEIGHT = 36;
const DESCRIBED_ROW_HEIGHT = 66;

/** Focus the next part's field after `from` in its board, or let go of the last one. */
function focusNextPart(from: HTMLInputElement) {
  const board = from.closest("[data-part-board]") ?? document;
  const all = [...board.querySelectorAll<HTMLInputElement>("input[data-part-input]")];
  const next = all[all.indexOf(from) + 1];
  if (next) next.focus();
  else from.blur();
}

export function GroupBox({
  label,
  box,
  terms,
  covers,
  counts,
  repeats,
  options,
  thumbOf,
  onOpen,
  onAdd,
  onRemove,
  canRetype,
  onRetype,
  pool,
  swapOf,
  onClear,
  tone,
  describe,
  glow,
  missing,
}: {
  label: string;
  box: BoxKey;
  terms: readonly Placed[];
  covers: Cover[];
  counts: Map<string, number>;
  /** Tags said more than once, and by whom. */
  repeats: ReadonlyMap<string, readonly string[]>;
  options: readonly TagSuggestion[];
  thumbOf: (id: string) => string | null;
  onOpen: () => void;
  onAdd: (name: string) => void;
  onRemove: (t: Placed) => void;
  /** Not until its part is known: moving to that box would close the editor
   * under what was typed. */
  canRetype: (t: Placed) => boolean;
  onRetype: (t: Placed, typed: string) => void;
  /** Library tags, suggested while a chip is retyped. */
  pool: readonly TagSuggestion[];
  swapOf: (t: Placed) => { label: string; run: () => void } | undefined;
  /** Takes out the Prompt's tags here and strikes the layers' (absent when there are none). */
  onClear?: () => void;
  tone?: string;
  /** A tag's description, shown under it in the suggestions. */
  describe: (id: string) => string | undefined;
  /** Lights the box up once (a new value replays it): the app just wrote
   * its tags. */
  glow?: number;
  /** A part the prompt says nothing about. */
  missing?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  // Nothing is highlighted until the arrows move into the list, so Enter
  // adds what was typed.
  const [active, setActive] = useState(-1);
  const addable = ADDABLE.has(box);
  // The chip being retyped, by where it stands in the prompt.
  const [editing, setEditing] = useState<string | null>(null);
  const matches = useMemo(() => {
    if (!open) return [];
    const query = q.trim().replace(/_/g, " ");
    return query ? fuzzyRank(query, options, (o) => o._id.replace(/_/g, " "), LIST_ROWS) : options.slice(0, LIST_ROWS);
  }, [open, q, options]);
  // On a phone the keyboard leaves little room below: the list goes up then,
  // off the next box, which can be tapped straight away. Sized by what it
  // holds, so a short list that fits below stays there.
  const listHeight = matches.reduce((h, m) => h + (describe(m._id) ? DESCRIBED_ROW_HEIGHT : ROW_HEIGHT), 8);
  const side = useDropSide(boxRef, open, Math.min(LIST_HEIGHT, listHeight));
  const add = (name: string) => {
    if (!name.trim()) return;
    onAdd(name);
    setQ("");
    setActive(-1);
  };
  const flat = useContext(FlatLayers);
  return (
    <div
      ref={boxRef}
      className={cn(
        "group/box relative py-2 transition-colors",
        flat ? "border-b last:border-b-0" : "rounded-lg border px-3",
        addable && "cursor-text hover:border-line-strong",
        flat ? (open ? "border-brand-400" : tone ? "border-amber-500/40" : "border-line") :
        open ? "border-brand-600/70 bg-canvas/80" : (tone ?? cn("bg-canvas/60", missing ? "border-dashed border-line" : "border-transparent")),
      )}
      onMouseDown={(e) => {
        if (!addable || (e.target as HTMLElement).closest("button, input, [tabindex]")) return;
        e.preventDefault();
        input.current?.focus();
      }}
    >
      {glow != null && <span key={glow} aria-hidden className="pointer-events-none absolute inset-0 rounded-lg animate-written-glow" />}
      <div className="mb-1.5 flex min-h-5 items-center gap-1.5 text-xs font-medium text-muted">
        {label}
        {missing && <span className="font-normal text-faint">Missing</span>}
        {onClear && (
          <Tooltip content={`Clear ${label}`} bubble className="ml-auto">
            <button
              type="button"
              onClick={onClear}
              aria-label={`Clear ${label}`}
              className="rounded p-1 text-faint opacity-0 transition-opacity hover:bg-white/10 hover:text-neutral-100 focus-visible:opacity-100 group-hover/box:opacity-100 [@media(hover:none)]:opacity-100"
            >
              <Eraser size={13} />
            </button>
          </Tooltip>
        )}
      </div>
      {covers.length > 0 && (
        <div className="mb-1.5 space-y-1.5">
          {covers.map((c) => (
            <CoverRow key={c.layer.key} cover={c} counts={counts} repeats={repeats} />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {covers.length > 0 && terms.length > 0 && <span className="pr-0.5 text-xs text-muted">{PROMPT_LABEL}</span>}
        {terms.map((t) => {
          const key = `${t.name}@${t.start}`;
          return key === editing ? (
            <ChipEditor
              key={key}
              term={t}
              pool={pool}
              onDone={(typed) => {
                setEditing(null);
                if (typed !== null) onRetype(t, typed);
              }}
            />
          ) : (
            <Chip
              key={key}
              term={t}
              counts={counts}
              repeated={repeatText(repeats, t, PROMPT_LABEL)}
              onRemove={() => onRemove(t)}
              onEdit={t.kind === "tag" && canRetype(t) ? () => setEditing(key) : undefined}
              swap={swapOf(t)}
            />
          );
        })}
        {addable && (
          <input
            ref={input}
            value={q}
            aria-label={`Add to ${label}`}
            data-part-input
            // Empty, Enter moves on to the next part (the phone keyboard's
            // Next), so filling them in turn needs no tap in between.
            enterKeyHint={q.trim() ? "enter" : "next"}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(-1);
            }}
            onFocus={() => {
              setOpen(true);
              onOpen();
            }}
            onBlur={() => setOpen(false)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const d = e.key === "ArrowDown" ? 1 : -1;
                setActive((a) => Math.max(0, Math.min(matches.length - 1, a + d)));
              } else if (e.key === "Tab" && matches.length && (q.trim() || active >= 0)) {
                e.preventDefault();
                add(matches[Math.max(0, active)]._id);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (active < 0 && !q.trim()) focusNextPart(e.currentTarget);
                else add(active >= 0 && matches[active] ? matches[active]._id : q);
              } else if (e.key === ",") {
                e.preventDefault();
                add(q);
              } else if (e.key === "Escape") {
                setQ("");
                input.current?.blur();
              } else if (e.key === "Backspace" && !q && terms.length) {
                onRemove(terms[terms.length - 1]);
              }
            }}
            className="h-6 min-w-[5rem] flex-1 border-0 bg-transparent p-0 text-xs text-neutral-100 outline-none focus-visible:shadow-none"
          />
        )}
      </div>
      {open && matches.length > 0 && (
        <TagSuggestList
          matches={matches}
          active={active}
          onActive={setActive}
          onPick={(m) => add(m._id)}
          thumbOf={thumbOf}
          descriptionOf={describe}
          className={cn("left-0 z-30", side.up ? "bottom-full mt-0 mb-1" : "top-full")}
          style={{ maxHeight: side.max }}
        />
      )}
    </div>
  );
}
