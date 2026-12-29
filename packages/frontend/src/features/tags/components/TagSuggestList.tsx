import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Asterisk,
  ChevronDown,
  ChevronRight,
  Box,
  FileImage,
  FolderOpen,
  Layers,
  Puzzle,
  Quote,
  Shirt,
  Tag,
  UserRound,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { useAnchoredPlace } from "@/hooks/useAnchoredPlace";
import { cn } from "@/lib/cn";
import { formatSearchTag, isManual, isPrompt } from "@/features/tags/lib/tags";
import { resourceLabel, sourceOf, type TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { smallThumb } from "@/lib/media";
import { dropSide } from "@/lib/dropSide";
import { scrollTopFor } from "@/features/tags/lib/scrollRow";

/**
 * The tag autocomplete dropdown: each row a tag with its kind and image
 * count, and its cover when `thumbOf` gives one. Positioned under its input
 * by the caller's `relative` wrapper, or wherever `className`/`style` put it;
 * with `anchor`, drawn over everything instead, on the side of that field with
 * room, so no scroll box (a dialog's body) cuts it off.
 */
export function TagSuggestList({
  matches,
  active,
  onActive,
  onPick,
  thumbOf,
  noteOf,
  descriptionOf,
  className,
  style,
  sections,
  anchor,
}: {
  matches: readonly TagSuggestion[];
  active: number;
  onActive: (i: number) => void;
  onPick: (s: TagSuggestion) => void;
  thumbOf?: (id: string) => string | null;
  /** A short label for a row (e.g. a character known only to the tagger). */
  noteOf?: (id: string) => string | null;
  /** The tag's one-sentence description, shown under its name. */
  descriptionOf?: (id: string) => string | undefined;
  className?: string;
  style?: React.CSSProperties;
  /** Rows grouped under a header per source (the gallery search), each
   * foldable; `matches` then holds only the rows of open sections, in
   * section order, and `list` every section with its row count. */
  sections?: {
    list: readonly { source: string; count: number }[];
    folded: readonly string[];
    onToggle: (source: string) => void;
  };
  /** The field it opens at, for one inside something that clips. */
  anchor?: React.RefObject<HTMLElement | null>;
}) {
  const place = useAnchoredPlace(!!anchor, anchor ?? NO_ANCHOR, placeAt, () => {});
  const listRef = useRef<HTMLUListElement>(null);
  // The row the pointer last made active: it is already under the cursor,
  // and scrolling then would slide the list under it and pick the next one.
  const pointerAt = useRef<number | null>(null);
  // Only a new list (typing), not a new array of the same rows.
  const shownKey = matches.map((m) => m._id).join("\n");
  useEffect(() => {
    const byPointer = pointerAt.current === active;
    pointerAt.current = null;
    if (byPointer) return;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!list || !row) return;
    // Where the row sits in the list's content, however the list is positioned.
    const offsetTop = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const top = scrollTopFor(list, { offsetTop, offsetHeight: row.offsetHeight });
    if (top !== null) list.scrollTop = top;
  }, [active, shownKey]);
  // One row; `badge` says its source on it (no section header to say it).
  const row = (s: TagSuggestion, i: number, badge: boolean) => {
    const description = s.detail ?? descriptionOf?.(s._id);
    const resource = resourceLabel(s._id);
    const source = s.source ?? resource?.kind;
    return (
      <li key={s._id} role="option" aria-selected={i === active} data-index={i}>
        <button
          type="button"
          onMouseEnter={() => {
            if (i === active) return;
            pointerAt.current = i;
            onActive(i);
          }}
          onMouseDown={(e) => {
            // mousedown (not click) so it fires before input blur.
            e.preventDefault();
            onPick(s);
          }}
          className={cn(
            "flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-sm",
            i === active ? "bg-brand-900/30" : "hover:bg-neutral-800/60",
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            {thumbOf && <Thumb url={thumbOf(s._id)} />}
            <span className="min-w-0">
              <span className="flex items-center gap-2 min-w-0">
                {/* Typed an alias: what was typed, then the tag it stands for. */}
                {s.via && (
                  <span className="flex shrink-0 items-center gap-1.5 text-faint">
                    <span className="max-w-[10rem] truncate">{s.via}</span>
                    <ArrowRight size={12} aria-hidden />
                    <span className="sr-only">is an alias of</span>
                  </span>
                )}
                <span className="truncate text-neutral-100">{s.label ?? resource?.name ?? formatSearchTag(s._id)}</span>
                {badge && source && (
                  <Badge tone={SOURCE_TONE[source] ?? "warning"} className="text-2xs shrink-0">
                    {source}
                  </Badge>
                )}
                {isManual(s._id) && (
                  <Badge tone="success" className="text-2xs shrink-0">
                    manual
                  </Badge>
                )}
                {noteOf?.(s._id) && (
                  <Badge tone="neutral" className="text-2xs shrink-0">
                    {noteOf(s._id)}
                  </Badge>
                )}
                {isPrompt(s._id) && (
                  <Badge tone="info" className="text-2xs shrink-0">
                    prompt
                  </Badge>
                )}
              </span>
              {description && <span className="line-clamp-2 text-xs leading-snug text-muted">{description}</span>}
            </span>
          </span>
          {s.count > 0 && <span className="tabular-nums text-xs text-faint shrink-0">{s.count.toLocaleString()}</span>}
          {/* Enter takes another row: the partial match is Shift+Enter's. */}
          {sections && source === "Partial" && i !== active && (
            <kbd className="hidden sm:inline shrink-0 px-1.5 py-0.5 rounded bg-raised border border-line-strong text-2xs font-mono text-neutral-300">
              <span aria-hidden>⇧↵</span>
              <span className="sr-only">Shift+Enter</span>
            </kbd>
          )}
        </button>
      </li>
    );
  };
  const list = (
    <ul
      ref={listRef}
      className={cn(
        "w-full max-h-72 overflow-auto rounded-lg border border-neutral-800 bg-neutral-900 shadow-xl shadow-black/40 py-1",
        anchor ? "fixed z-[960]" : "absolute z-20 mt-1",
        className,
      )}
      style={anchor ? { ...(place ?? { visibility: "hidden" }), ...style } : style}
      role="listbox"
    >
      {sections
        ? sections.list.map(({ source, count }, n) => {
            const meta = SOURCE_META[source];
            const folded = sections.folded.includes(source);
            const Icon = meta?.icon;
            return (
              <React.Fragment key={source}>
                <li role="presentation" className={cn(n > 0 && "mt-1 border-t border-line/60 pt-1")}>
                  <button
                    type="button"
                    // Keeps focus (and the list) in the search box.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => sections.onToggle(source)}
                    aria-expanded={!folded}
                    aria-label={`${meta?.plural ?? source}, ${folded ? "show" : "hide"}`}
                    className={cn(
                      "flex w-full items-center gap-1.5 px-3 py-1 text-2xs font-medium uppercase tracking-wider hover:bg-neutral-800/40",
                      meta?.text ?? "text-faint",
                    )}
                  >
                    {Icon && <Icon size={12} aria-hidden />}
                    <span>{meta?.plural ?? source}</span>
                    <span className="ml-auto flex items-center gap-1.5 text-faint">
                      {folded && <span className="tabular-nums normal-case tracking-normal">{count}</span>}
                      {folded ? <ChevronRight size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
                    </span>
                  </button>
                </li>
                {!folded &&
                  matches.map((s, i) => (sourceOf(s) === source ? row(s, i, false) : null))}
              </React.Fragment>
            );
          })
        : matches.map((s, i) => row(s, i, true))}
    </ul>
  );
  // Inside the dialog holding the field, if any, so its focus stays the dialog's.
  return anchor ? createPortal(list, anchor.current?.closest<HTMLElement>("[role=dialog]") ?? document.body) : list;
}

const NO_ANCHOR = { current: null };
// The list's own max-h-72.
const LIST_HEIGHT = 288;
const GAP = 4;
function placeAt(r: DOMRect): React.CSSProperties {
  const { up, max } = dropSide(r.top - GAP, window.innerHeight - r.bottom - GAP, LIST_HEIGHT);
  return {
    left: r.left,
    width: r.width,
    maxHeight: max,
    ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
  };
}

// Each source's section: its icon, colour and heading.
const SOURCE_META: Record<string, { icon: LucideIcon; text: string; plural: string }> = {
  Tag: { icon: Tag, text: "text-neutral-400", plural: "Tags" },
  Partial: { icon: Asterisk, text: "text-neutral-300", plural: "Partial match" },
  Character: { icon: UserRound, text: "text-brand-300", plural: "Characters" },
  Library: { icon: FolderOpen, text: "text-sky-300", plural: "Libraries" },
  File: { icon: FileImage, text: "text-sky-300", plural: "Files" },
  Prompt: { icon: Quote, text: "text-sky-300", plural: "Prompt contains" },
  LoRA: { icon: Layers, text: "text-amber-300", plural: "LoRAs" },
  Embedding: { icon: Puzzle, text: "text-amber-300", plural: "Embeddings" },
  Checkpoint: { icon: Box, text: "text-amber-300", plural: "Checkpoints" },
  Outfit: { icon: Shirt, text: "text-emerald-300", plural: "Outfits" },
  Workflow: { icon: Workflow, text: "text-amber-300", plural: "Workflows" },
};

// Each source its own colour, so a mixed list reads at a glance. Loras,
// embeddings and checkpoints share one: they are all what made the image.
const SOURCE_TONE: Record<string, BadgeTone> = {
  Tag: "neutral",
  Partial: "neutral",
  Character: "brand",
  Library: "info",
  File: "info",
  Prompt: "info",
  Outfit: "success",
};

/** A tag's cover in the list, or an empty square to keep rows aligned. */
function Thumb({ url }: { url: string | null }) {
  return url ? (
    <img src={smallThumb(url)} alt="" loading="lazy" className="h-8 w-8 shrink-0 rounded object-cover bg-raised" />
  ) : (
    <span className="h-8 w-8 shrink-0 rounded bg-raised/60" />
  );
}
