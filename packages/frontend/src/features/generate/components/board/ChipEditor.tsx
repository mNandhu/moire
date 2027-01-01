import { useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { Placed } from "@/features/generate/lib/promptBoard";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { formatTag } from "@/features/tags/lib/tags";
import { TONE } from "./tone";

const NONE: readonly TagSuggestion[] = [];

/** A chip being retyped in place: Enter or leaving it keeps what was typed,
 * Escape puts the tag back. Suggestions show once the text differs. */
export function ChipEditor({ term, pool, onDone }: {
  term: Placed;
  /** The library's tags, to suggest from. */
  pool: readonly TagSuggestion[];
  /** What was typed; null when nothing changed. */
  onDone: (typed: string | null) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const was = term.written.replace(/\\([()])/g, "$1");
  const [val, setVal] = useState(was);
  const [shut, setShut] = useState(false);
  // Closing takes the field away, and with it comes a blur.
  const done = useRef(false);
  const finish = (typed: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(typed?.trim() && typed.trim() !== was ? typed : null);
  };
  const query = val.trim();
  const matches = useTagMatches(query, query && query !== was ? pool : NONE);
  const open = !shut && matches.length > 0;
  const nav = useSuggestNav({
    matches,
    open,
    onPick: (m) => finish(formatTag(m._id)),
    onClose: () => setShut(true),
    // What was typed is kept as typed until a row is arrowed to.
    enter: "moved",
    tab: true,
    resetKey: query,
  });
  return (
    <>
      <input
        ref={field}
        autoFocus
        value={val}
        size={Math.max(4, val.length)}
        aria-label={`Edit ${was}`}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setVal(e.target.value);
          setShut(false);
        }}
        onKeyDown={(e) => {
          if (nav.onKeyDown(e)) return;
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            finish(val);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            finish(null);
          }
        }}
        onBlur={() => finish(val)}
        className={cn("h-6 min-w-0 max-w-full rounded-md border px-1.5 text-xs outline-none ring-1 ring-brand-400 focus-visible:shadow-none", TONE[term.box])}
        {...nav.ariaProps}
      />
      {open && (
        <TagSuggestList matches={matches} active={nav.active} onActive={nav.setActive} onPick={(m) => finish(formatTag(m._id))} anchor={field} />
      )}
    </>
  );
}
