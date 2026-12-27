import { useModelName } from "@/features/civitai/hooks/useModelName";
import type { NameOf } from "@/features/metadata/lib/modelNames";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/Tooltip";
import { useDismiss } from "@/hooks/useDismiss";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useLocalPref } from "@/hooks/useLocalPref";
import { GALLERY } from "@/lib/shortcuts";
import { formatTag } from "@/features/tags/lib/tags";
import { levelChoices, levelLabel } from "@/features/tags/lib/sensitivity";
import { useSensitivity } from "@/features/tags/lib/sensitivityQueries";
import { groupLabel, groupOf } from "@/features/tags/lib/tagGroups";
import { useTagGroups } from "@/features/tags/lib/queries";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import { resourceLabel, sourceOf, type TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import {
  outfitName,
  resolveTerm,
  rowTerm,
  termRowId,
  type KnownOutfit,
  type SearchContext,
} from "@/features/tags/lib/searchTerms";
import { imageNameSearchQuery, promptSearchQuery } from "@/features/images/lib/queries";
import type { Filters } from "@/features/images/lib/imageFilter";
import { queryTerms, termText, tryParseQuery, type Term } from "@/features/images/lib/query";
import {
  QUERY_ERRORS,
  checkPieces,
  rejectedAt,
  rejectionText,
  commitTyped,
  joinPieces,
  pieceOf,
  splitPieces,
  type Piece,
} from "@/features/images/lib/queryPieces";
import {
  bySource,
  enterRow,
  keepsTyping,
  phraseTerm,
  gallerySuggestions,
  serverQuery,
  typedPattern,
  type SearchCharacter,
  type SearchLibrary,
} from "@/features/images/lib/gallerySearch";

type Props = {
  /** The applied query (the URL's). */
  q: string;
  /** A new query to apply, and any single field a term set instead
   * (`library:x`). */
  onApply: (q: string, scope?: Partial<Filters>) => void;
  /** Tags to autocomplete against, with image counts. */
  suggestions: TagSuggestion[];
  /** Loras, embeddings, outfits, checkpoints, workflows. */
  resources: TagSuggestion[];
  characters: readonly SearchCharacter[];
  libraries: readonly SearchLibrary[];
  outfits: readonly KnownOutfit[];
  context: SearchContext;
  /** The Quarantined view: the prompt row looks in it instead. */
  quarantined?: boolean;
  placeholder?: string;
  /** The box got focus (the gallery loads what only the search needs). */
  onFocus?: () => void;
  /** A query the server refused (`q`, its 422 `detail`), and the one the
   * gallery went `back` to, if any: the box keeps showing the refused one,
   * marked, until it is edited. */
  rejected?: { q: string; detail: string; back: string | null } | null;
};

const NO_RESOURCES: TagSuggestion[] = [];

/** What a term's chip says: its kind (or tag group) and its name. */
function termLabel(
  t: Term,
  { characters, outfits, groupOfTag, nameOf }: { nameOf: NameOf; characters: readonly SearchCharacter[]; outfits: readonly KnownOutfit[]; groupOfTag: (tag: string) => string | null },
): { kind: string | null; name: string } {
  switch (t.kind) {
    case "character": {
      const c = characters.find((x) => x.tag.toLowerCase() === t.value.toLowerCase());
      return { kind: "Character", name: c?.label ?? formatTag(t.value) };
    }
    case "outfit":
      return { kind: "Outfit", name: outfitName(t.value, outfits) };
    case "lora":
      return { kind: "LoRA", name: nameOf("lora", t.value) };
    case "embedding":
      return { kind: "Embedding", name: nameOf("embedding", t.value) };
    case "file":
      return { kind: "File", name: t.value };
    case "in_prompt":
      return { kind: "Prompt", name: t.value };
    case "pattern":
      return { kind: "Partial", name: resourceLabel(t.value, { patterns: true })?.name ?? t.value };
    case "ai":
      return { kind: "AI", name: formatTag(t.value) };
    case "drawn":
      return { kind: "Drawn", name: formatTag(t.value) };
    case "manual":
      return { kind: "Manual", name: formatTag(t.value) };
    case "prompt":
      return { kind: "Prompt tag", name: formatTag(t.value) };
    case "library":
      return { kind: "Library", name: t.value };
    case "model":
      return { kind: "Checkpoint", name: t.value };
    case "workflow":
      return { kind: "Workflow", name: t.value };
    case "level":
      return { kind: "Level", name: levelLabel(t.value) };
    default:
      return { kind: groupOfTag(t.value), name: formatTag(t.value) };
  }
}

/** The leading `-` and `(` of typed text, set aside from what it searches. */
const leadOf = (text: string) => /^[-(\s]*/.exec(text)?.[0] ?? "";

/**
 * The gallery search: one boolean query (features/images/lib/query.ts)
 * typed like a log search, its terms shown as chips and its operators and
 * brackets as marks between them. A space ends a term (space is AND);
 * `or`, `-` and brackets group. Typing suggests for the term under the
 * caret; Enter, Tab or a picked row commits it. A chip opens as text when
 * clicked (or by Backspace beside it), with completion, and Escape puts it
 * back; its text deleted, Enter or leaving the box drops the term. A query that doesn't parse stays in the box, marked, while the last
 * one that did stays applied.
 */
export const QueryInput = forwardRef<HTMLInputElement, Props>(function QueryInput(
  { q, onApply, suggestions, resources, characters, libraries, outfits, context, quarantined, placeholder, onFocus, rejected },
  ref,
) {
  const [pieces, setPieces] = useState<string[]>(() => splitPieces(q));
  const [caret, setCaret] = useState(() => splitPieces(q).length);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  // A chip opened for editing: what Escape puts back.
  const [editing, setEditing] = useState<string | null>(null);
  const applied = useRef(q);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);

  // A query from outside (a link, Back) replaces what the box shows.
  useEffect(() => {
    if (q === applied.current) return;
    // The gallery went back from a query the server refused: the box keeps
    // the refused one to fix.
    const keep = rejected != null && rejected.back === q && rejected.q === applied.current;
    applied.current = q;
    if (keep) return;
    const next = splitPieces(q);
    setPieces(next);
    setCaret(next.length);
    setText("");
    setEditing(null);
  }, [q, rejected]);

  const nameOf = useModelName();
  const check = useMemo(() => checkPieces(pieces), [pieces]);
  const { data: tagGroups } = useTagGroups({ enabled: pieces.length > 0 });
  const groupOfTag = (tag: string) => {
    const g = groupOf(tagGroups, tag);
    return g ? groupLabel(g) : null;
  };

  // What the query holds, not offered again.
  const selected = useMemo(() => {
    const parsed = tryParseQuery(joinPieces(pieces));
    return new Set(parsed.error ? [] : queryTerms(parsed.node).map(termRowId));
  }, [pieces]);

  // Suggestions for the term being typed, its `-` / `(` set aside, and
  // inside a quote what it holds: `"filler 04` finds that file, and the
  // picked row's term takes the quote's place.
  const lead = leadOf(text);
  const typed = text.slice(lead.length).replace(/^"|"$/g, "");
  const pool = useMemo(() => suggestions.filter((s) => !selected.has(s._id)), [suggestions, selected]);
  const plain = useTagMatches(typed, pool, NO_RESOURCES);
  const fileText = serverQuery(typed, "file");
  const asked = useDebouncedValue(fileText, 200);
  const { data: fileHits, isFetching: filesFetching } = useQuery({
    ...imageNameSearchQuery(asked ?? ""),
    enabled: !!asked,
    placeholderData: keepPreviousData,
  });
  const files = asked && asked === fileText ? fileHits : undefined;
  const promptText = serverQuery(typed, "promptText");
  const askedPrompt = useDebouncedValue(promptText, 200);
  const { data: promptHits, isFetching: promptsFetching } = useQuery({
    ...promptSearchQuery(askedPrompt ?? "", quarantined),
    enabled: !!askedPrompt,
    placeholderData: keepPreviousData,
  });
  const prompts = askedPrompt && askedPrompt === promptText ? promptHits : undefined;
  // The server's rows for the typed text aren't in yet.
  const serverPending =
    (fileText != null && (asked !== fileText || filesFetching)) ||
    (promptText != null && (askedPrompt !== promptText || promptsFetching));
  const { data: sensitivity } = useSensitivity();
  const levels = useMemo(() => levelChoices(sensitivity), [sensitivity]);
  const matches = useMemo(
    () =>
      gallerySuggestions(typed, { tagRows: plain, tags: suggestions, resources, characters, libraries, files, prompts, levels, selected }),
    [typed, plain, suggestions, resources, characters, libraries, files, prompts, levels, selected],
  );
  const [folded, setFolded] = useLocalPref<string[]>("moire.gallery.searchFolded", []);
  const grouped = useMemo(() => bySource(matches), [matches]);
  const shown = useMemo(() => grouped.rows.filter((r) => !folded.includes(sourceOf(r))), [grouped, folded]);
  const showDropdown = open && matches.length > 0;

  /** `next` shown, and applied when it parses (with any field a term set). */
  const apply = (next: string[], scope?: Partial<Filters>) => {
    setPieces(next);
    const joined = joinPieces(next);
    if (checkPieces(next).ok && (joined !== applied.current || scope)) {
      applied.current = joined;
      onApply(joined, scope);
    }
  };

  /** Raw pieces resolved for the gallery (a character by name becomes its
   * tag, `library:x` sets the library) and put in at the caret. */
  const insert = (raw: string[], base = pieces, at = caret) => {
    const out: string[] = [];
    let scope: Partial<Filters> | undefined;
    for (const p of raw) {
      const piece = pieceOf(p);
      if (piece.type !== "term") {
        out.push(p);
        continue;
      }
      const r = resolveTerm(piece.term, context);
      if ("term" in r) out.push((piece.negated ? "-" : "") + termText(r.term));
      else if (piece.negated) out.push(p); // can't NOT a library: the parse says so
      else if ("scope" in r) scope = { ...scope, ...r.scope };
    }
    const next = [...base.slice(0, at), ...out, ...base.slice(at)];
    setCaret(at + out.length);
    setEditing(null);
    apply(next, scope);
    return next;
  };

  /** Commit the typed text: `all` takes the last word too. */
  const commit = (value: string, all: boolean) => {
    const { pieces: raw, rest } = commitTyped(value, all);
    setText(rest);
    if (raw.length) insert(raw);
  };

  /** The typed text as it commits whole (Enter, leaving the box): a run-on
   * file name or prompt words stays one term. */
  const wholeText = () => {
    const phrase = text.includes('"') ? null : phraseTerm(typed, matches);
    return phrase != null ? lead + phrase : text;
  };

  /** With nothing typed, the box is the search: a chip opened and its text
   * deleted took a piece out without applying it. The query the server just
   * refused isn't asked again. */
  const settle = (next = pieces) => {
    setEditing(null);
    if (joinPieces(next) !== rejected?.q) apply(next);
  };

  const pick = (s: TagSuggestion) => {
    const { pieces: raw } = commitTyped(lead + termText(rowTerm(s._id)), true);
    setText("");
    insert(raw);
  };

  /** Piece `i` back into the box as text. */
  const openPiece = (i: number) => {
    let base = pieces;
    let idx = i;
    if (text.trim()) {
      base = insert(commitTyped(wholeText(), true).pieces);
      if (caret <= i) idx += base.length - pieces.length;
    }
    const piece = base[idx];
    setPieces([...base.slice(0, idx), ...base.slice(idx + 1)]);
    setCaret(idx);
    setText(piece);
    setEditing(piece);
    setOpen(true);
    inputRef.current?.focus();
  };

  const removePiece = (i: number) => {
    if (caret > i) setCaret(caret - 1);
    apply([...pieces.slice(0, i), ...pieces.slice(i + 1)]);
  };

  const nav = useSuggestNav({
    matches: shown,
    open: showDropdown,
    onPick: pick,
    onClose: () => setOpen(false),
    resetKey: `${typed}\n${folded.join("\n")}`,
    start: enterRow(typed, shown),
  });

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    // Shift+Enter: every tag holding the text, whatever is highlighted.
    if (e.shiftKey && GALLERY.searchTyped.keys.includes(e.key)) {
      const pattern = typedPattern(typed, matches);
      if (pattern) {
        e.preventDefault();
        setText("");
        insert(commitTyped(lead + termText(rowTerm(pattern)), true).pieces);
        nav.reset();
        return;
      }
    }
    if (nav.onKeyDown(e)) return;
    if (e.key === "Enter" || (e.key === "Tab" && text.trim())) {
      if (!text.trim()) return settle();
      e.preventDefault();
      commit(wholeText(), true);
    } else if (e.key === "Escape" && editing != null) {
      e.preventDefault();
      setText("");
      const next = [...pieces.slice(0, caret), editing, ...pieces.slice(caret)];
      setPieces(next);
      setCaret(caret + 1);
      settle(next);
    } else if (!text && e.key === "Backspace" && caret > 0) {
      e.preventDefault();
      openPiece(caret - 1);
    } else if (!text && e.key === "ArrowLeft" && caret > 0) {
      e.preventDefault();
      setCaret(caret - 1);
    } else if (!text && e.key === "ArrowRight" && caret < pieces.length) {
      e.preventDefault();
      setCaret(caret + 1);
    }
  };

  useDismiss(wrapRef, () => setOpen(false), open, { escape: false });

  const refused = check.ok && rejected != null && joinPieces(pieces) === rejected.q ? rejected.detail : null;
  const errorText = !check.ok
    ? (QUERY_ERRORS[check.code] ?? "This search doesn't read right")
    : refused != null
      ? rejectionText(refused)
      : null;
  const errorAt = new Set(!check.ok ? check.at : refused != null ? rejectedAt(pieces, refused) : []);

  const renderPiece = (p: string, i: number) => {
    const info: Piece = pieceOf(p);
    const bad = errorAt.has(i);
    const mark = (node: React.ReactNode) =>
      bad ? (
        <Tooltip key={i} content={errorText} bubble>
          {node}
        </Tooltip>
      ) : (
        <span key={i} className="contents">
          {node}
        </span>
      );
    if (info.type === "term") {
      const { kind, name } = termLabel(info.term, { characters, outfits, groupOfTag, nameOf });
      const label = info.negated ? `not ${name}` : name;
      return mark(
        <span
          data-query-piece={i}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border pl-2 pr-1 py-0.5 max-w-full",
            info.negated ? "bg-rose-400/10 border-rose-300/40 text-rose-50" : "bg-brand-900/30 border-brand-700/60 text-brand-100",
            bad && "ring-1 ring-red-400/80",
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openPiece(i);
            }}
            aria-label={`Edit ${label}`}
            className="inline-flex items-center gap-1 min-w-0 focus-visible:shadow-none"
          >
            {info.negated && <span className="text-rose-300 font-semibold" aria-hidden>−</span>}
            {kind && (
              <span className={cn("text-2xs uppercase tracking-wide truncate max-w-[8rem]", info.negated ? "text-rose-300" : "text-brand-300")}>
                {kind}
              </span>
            )}
            <span className="truncate max-w-[12rem]">{name}</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              removePiece(i);
            }}
            className={cn("rounded p-0.5", info.negated ? "text-rose-300 hover:bg-rose-400/20" : "text-brand-300 hover:bg-brand-700/40 hover:text-brand-100")}
            aria-label={`Remove ${label}`}
          >
            <X size={13} />
          </button>
        </span>,
      );
    }
    const glyph =
      info.type === "op" ? (
        <span className="text-2xs font-semibold tracking-wider text-amber-300">{info.op}</span>
      ) : info.type === "open" ? (
        <span className="text-lg leading-none font-light text-faint">
          {info.negated && <span className="text-rose-300 font-semibold text-sm mr-0.5">−</span>}(
        </span>
      ) : info.type === "close" ? (
        <span className="text-lg leading-none font-light text-faint">)</span>
      ) : (
        <span className="text-neutral-200">{p}</span>
      );
    const glyphName =
      info.type === "op" ? info.op.toLowerCase() : info.type === "open" ? (info.negated ? "not (" : "(") : info.type === "close" ? ")" : p;
    return mark(
      <button
        type="button"
        data-query-piece={i}
        onClick={(e) => {
          e.stopPropagation();
          openPiece(i);
        }}
        aria-label={`Edit ${glyphName}`}
        className={cn("rounded px-1 py-0.5 hover:bg-raised", bad && "ring-1 ring-red-400/80", info.type === "bad" && "border border-dashed border-red-400/60")}
      >
        {glyph}
      </button>,
    );
  };

  const atEnd = caret >= pieces.length;
  const input = (
    <input
      key="input"
      ref={inputRef}
      value={text}
      onChange={(e) => {
        setOpen(true);
        const v = e.target.value;
        // A space ends a term, as a paste does, except in a file name or
        // prompt words (`filler 04`): once one runs on past a space it stays
        // one term until a row is picked or Enter commits it.
        // A quote is commitTyped's to keep together.
        const quoted = text.includes('"');
        const phrase = !quoted && /\S\s/.test(text);
        const spaced = !quoted && v.startsWith(text) && /^\s+$/.test(v.slice(text.length));
        if (phrase || (spaced && keepsTyping(typed, matches, serverPending))) setText(v);
        else if (/\s/.test(v)) commit(v, false);
        else setText(v);
      }}
      onPaste={(e) => {
        const pasted = e.clipboardData.getData("text");
        if (!/\s/.test(pasted)) return;
        e.preventDefault();
        const t = e.currentTarget;
        const v = text.slice(0, t.selectionStart ?? text.length) + pasted + text.slice(t.selectionEnd ?? text.length);
        commit(v, true);
      }}
      onFocus={() => {
        setOpen(true);
        onFocus?.();
      }}
      onBlur={() => {
        if (!text.trim()) settle();
        else if (!editing) commit(wholeText(), true);
      }}
      onKeyDown={onKeyDown}
      placeholder={pieces.length ? "" : (placeholder ?? "Search…")}
      aria-label="Search the gallery"
      aria-invalid={errorText != null || undefined}
      className={cn(
        "bg-transparent px-1 py-0.5 text-neutral-100 placeholder:text-faint outline-none focus-visible:shadow-none",
        atEnd ? "flex-1 min-w-[4rem]" : "min-w-[1ch]",
      )}
      style={atEnd ? undefined : { width: `${Math.max(1, text.length + 1)}ch` }}
      {...nav.ariaProps}
    />
  );

  return (
    <div ref={wrapRef} className="relative">
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 w-full rounded-lg bg-neutral-950/70 border px-2 py-1.5 text-sm transition-colors cursor-text",
          errorText == null ? "border-neutral-800 focus-within:border-brand-600/60" : "border-red-500/50",
        )}
        onClick={() => {
          setCaret(pieces.length);
          inputRef.current?.focus();
        }}
      >
        <Search size={16} className="text-faint ml-1 shrink-0" />
        {pieces.slice(0, caret).map((p, i) => renderPiece(p, i))}
        {input}
        {pieces.slice(caret).map((p, i) => renderPiece(p, caret + i))}
        {errorText && <span className="sr-only" role="status">{errorText}</span>}
      </div>

      {showDropdown && (
        <TagSuggestList
          matches={shown}
          active={nav.active}
          onActive={nav.setActive}
          onPick={pick}
          sections={{
            list: grouped.sections,
            folded,
            onToggle: (source) => setFolded((f) => (f.includes(source) ? f.filter((x) => x !== source) : [...f, source])),
          }}
        />
      )}
    </div>
  );
});
