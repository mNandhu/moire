import { useContext, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Tags, TextCursorInput, X } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatWeight, toPromptText } from "@/features/tags/lib/tags";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { displayWord, embeddingWord, isEmbedding } from "../lib/compose";
import type { Preset } from "../lib/generate";
import type { PresetRef } from "../lib/generateForm";
import { appendPiece, promptTerms, removeTerms, type PromptTerm } from "../lib/prompt/promptOutline";
import { PresetControl } from "./Layers";
import { NarrowLayers } from "./LayerFrame";
import { AddLabel, EmbeddingIcon, EmbeddingPreview, PartHead } from "./ModelParts";
import { PromptInput } from "./PromptInput";

/** The negative prompt: a preset, then its own words as chips to scan, take
 * out and add to. Clicking one opens the text at it (weights, groups and
 * order are the text's); the button switches between the two. */
export function NegativePrompt({ preset, onPreset, presets, value, onChange, pool, embeddings, invalid }: {
  preset: PresetRef;
  onPreset: (v: PresetRef) => void;
  presets: readonly Preset[] | undefined;
  value: string;
  onChange: (v: string) => void;
  pool: readonly TagSuggestion[];
  embeddings: readonly string[];
  invalid?: boolean;
}) {
  const [asText, setAsText] = useState(false);
  const narrow = useContext(NarrowLayers);
  // In the column an empty one is just its heading, as the LoRAs are.
  const [opened, setOpened] = useState(false);
  const folded = narrow && !opened && !preset && !value.trim();
  const well = useRef<HTMLDivElement>(null);
  const openText = (at?: PromptTerm) => {
    flushSync(() => setAsText(true));
    const area = well.current?.querySelector("textarea");
    area?.focus();
    if (at) area?.setSelectionRange(at.nameStart, at.nameEnd);
  };
  const presetRow = (
    <div className={cn("flex min-w-0 flex-1 items-center gap-2.5", narrow && "-mr-2")}>
      <PresetControl kind="negative" value={preset} onChange={onPreset} presets={presets} label="Negative preset" />
    </div>
  );
  const asTextButton = (
    <Tooltip content={asText ? "Show as tags" : "Edit as text"} bubble>
      <Button size="iconSm" variant="ghost" aria-label={asText ? "Show the negative as tags" : "Edit the negative as text"}
        onClick={() => (asText ? setAsText(false) : openText())}>
        {asText ? <Tags size={14} /> : <TextCursorInput size={14} />}
      </Button>
    </Tooltip>
  );
  if (folded) {
    return (
      <section aria-label="Negative" className="px-4 py-2">
        <PartHead label="Negative" part="negative" column>
          <button type="button" aria-label="Add a negative prompt" onClick={() => {
            flushSync(() => setOpened(true));
            well.current?.querySelector("input")?.focus();
          }}><AddLabel>Negative</AddLabel></button>
        </PartHead>
      </section>
    );
  }
  return (
    // Emptied while in use, it stays: only one left empty shows as a heading.
    <section aria-label="Negative" onFocus={() => setOpened(true)} className={cn("px-4 pb-4", narrow ? "pt-2" : "pt-2.5")}>
      {narrow ? (
        <PartHead label="Negative" part="negative" column picked={presetRow}>{asTextButton}</PartHead>
      ) : (
        <div className="flex min-h-[2.25rem] items-center gap-3">
          <span className="w-[4.5rem] shrink-0 text-xs font-medium text-muted">Negative</span>
          {presetRow}
          {asTextButton}
        </div>
      )}
      <div ref={well} className={cn(WELL, "mt-1.5", invalid && "border-red-700")}>
        {asText ? (
          <PromptInput label="Negative prompt" value={value} onChange={onChange} suggestions={pool} embeddings={embeddings}
            rows={3} placeholder="Something to avoid" invalid={invalid} className="block text-sm focus-visible:shadow-none" />
        ) : (
          <Words value={value} onChange={onChange} pool={pool} embeddings={embeddings} onOpen={openText} />
        )}
      </div>
    </section>
  );
}

/** Where a prompt is written: sunk into the sheet. */
export const WELL = "rounded-lg border border-line bg-canvas px-3 py-2 transition-colors focus-within:border-brand-500/70";

const plain = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");

const wordOf = (t: PromptTerm): string => (t.kind === "embedding" ? displayWord(t.name) : displayWord(t.written.replace(/\\([()])/g, "$1")));

function Words({ value, onChange, pool, embeddings, onOpen }: {
  value: string;
  onChange: (v: string) => void;
  pool: readonly TagSuggestion[];
  embeddings: readonly string[];
  onOpen: (at: PromptTerm) => void;
}) {
  const terms = useMemo(() => promptTerms(value), [value]);
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const resources = useMemo(() => embeddings.map((n) => ({ _id: embeddingWord(n), count: 0 })), [embeddings]);
  const ranked = useTagMatches(typed, pool, resources);
  // An embedding whose name starts with it ("bad ha", bad-hands-5) comes before the tags.
  const matches = useMemo(() => {
    const begins = (s: TagSuggestion) => isEmbedding(s._id) && plain(displayWord(s._id)).startsWith(plain(typed));
    return [...ranked.filter(begins), ...ranked.filter((s) => !begins(s))];
  }, [ranked, typed]);
  const listed = open && !!typed.trim() && matches.length > 0;
  const add = (piece: string) => {
    const text = piece.replace(/^[,\s]+|[,\s]+$/g, "");
    setTyped("");
    if (text) onChange(appendPiece(value, text));
  };
  const nav = useSuggestNav({
    matches, open: listed, resetKey: typed, enter: "moved", tab: true,
    onPick: (s) => add(isEmbedding(s._id) ? s._id : toPromptText([s._id])),
    onClose: () => setOpen(false),
  });
  return (
    <div
      className="flex min-h-[3.25rem] cursor-text flex-wrap content-start items-center gap-1.5"
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest("button, input")) return;
        e.preventDefault();
        input.current?.focus();
      }}
    >
      {terms.map((t) => (
        <Word key={t.start} term={t} onOpen={() => onOpen(t)} onRemove={() => onChange(removeTerms(value, [t]))} />
      ))}
      <div ref={field} className="min-w-[9rem] flex-1">
        <input
          ref={input}
          aria-label="Add to the negative prompt"
          value={typed}
          placeholder={terms.length ? "" : "Something to avoid"}
          onChange={(e) => {
            // A pasted list goes in whole.
            if (e.target.value.includes(",")) return add(e.target.value);
            setTyped(e.target.value);
            setOpen(true);
          }}
          onBlur={() => {
            setOpen(false);
            add(typed);
          }}
          onKeyDown={(e) => {
            // Ctrl/Cmd+Enter queues: with what is typed, too.
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return flushSync(() => add(typed));
            if (nav.onKeyDown(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              add(typed);
            } else if (e.key === "Backspace" && !typed && terms.length) {
              onChange(removeTerms(value, [terms[terms.length - 1]]));
            }
          }}
          {...nav.ariaProps}
          className="h-6 w-full border-0 bg-transparent p-0 text-sm text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none"
        />
      </div>
      {listed && (
        <TagSuggestList anchor={field} matches={matches} active={nav.active} onActive={nav.setActive}
          onPick={(s) => add(isEmbedding(s._id) ? s._id : toPromptText([s._id]))} className="min-w-72" />
      )}
    </div>
  );
}

function Word({ term, onOpen, onRemove }: { term: PromptTerm; onOpen: () => void; onRemove: () => void }) {
  const embedding = term.kind === "embedding";
  const word = wordOf(term);
  const chip = (
    <span className={cn(
      "inline-flex max-w-full items-center rounded-md border text-[13px] leading-5",
      embedding ? "border-brand-500/50 bg-brand-500/10 text-brand-100" : "border-line bg-raised text-neutral-200",
    )}>
      <button type="button" onClick={onOpen} aria-label={`Edit ${word}`}
        className="inline-flex min-w-0 items-center gap-1 rounded-md py-0.5 pl-2 pr-0.5 text-left hover:text-white">
        {embedding && <EmbeddingIcon />}
        <span className="min-w-0 [overflow-wrap:anywhere]">{word}</span>
        {term.weight != null && <span className="text-2xs tabular-nums text-amber-200">{formatWeight(term.weight)}</span>}
      </button>
      <button type="button" onClick={onRemove} aria-label={`Remove ${word}`}
        className="mr-0.5 rounded p-0.5 opacity-50 hover:bg-white/10 hover:opacity-100">
        <X size={12} />
      </button>
    </span>
  );
  return embedding ? <Tooltip content={<EmbeddingPreview name={displayWord(term.name)} />} className="max-w-full">{chip}</Tooltip> : chip;
}
