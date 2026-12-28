import { useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Check, Download, Search, ThumbsUp, X } from "lucide-react";
import { useToast } from "@/components/ui/Toasts";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useDismiss } from "@/hooks/useDismiss";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSuggestNav } from "@/features/tags/hooks/useSuggestNav";
import { useLinking } from "../hooks/useLinking";
import type { CatalogueState } from "../hooks/useCatalogueState";
import { Figure } from "./parts";
import { civitaiAddress, civitaiHref, downloadAddress, modelOf, useSuggestions, type CivitaiTile, type FromList } from "../lib/civitai";

/** `raw`: what was typed, as it is. */
type Row = { _id: string; count: number; raw?: string; word?: string; model?: CivitaiTile };
const ALL = { checkpoint: "All checkpoints", lora: "All LoRAs", embedding: "All embeddings" };

/** The catalogue's search. Typing only completes: words to go on with, and the
 * models that fit, each leading to its page. The list of what was found comes
 * on Enter, of everything when nothing was typed. */
export function CatalogueSearch({ s, end }: { s: CatalogueState; /** At the bar's end. */ end?: ReactNode }) {
  const { kind, base, q } = s.query;
  const [value, setValue] = useState(q);
  // The address moved on (Back, Browse, Filters): so does the box.
  const at = `${s.browsing} ${q}`;
  const [seen, setSeen] = useState(at);
  if (at !== seen) {
    setSeen(at);
    setValue(q);
  }
  const wrap = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const typed = useDebouncedValue(value.trim(), 200);
  const { data } = useSuggestions({ kind, base, q: typed }, open);
  const raw = value.trim();
  const found = raw ? data : undefined;
  const rows: Row[] = useMemo(() => [
    { _id: "raw", count: 0, raw },
    ...(found?.words ?? []).map((word) => ({ _id: `word:${word}`, count: 0, word })),
    ...(found?.models ?? []).map((model) => ({ _id: `model:${model.id}`, count: 0, model })),
  ], [found, raw]);
  const shown = open && (!!raw || s.browsing);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const linking = useLinking();
  const go = (model: number, version?: number) => void navigate(civitaiHref(model, version, linking), { state: { list: pathname + search } satisfies FromList });
  const { push } = useToast();
  const lookUp = useMutation({ mutationFn: modelOf, onError: (e) => push(errorText(e), "error") });
  /** An address pasted leads right there. */
  const change = (to: string) => {
    const address = civitaiAddress(to);
    if (address) return go(address.model, address.version);
    const version = downloadAddress(to);
    if (version) return lookUp.mutate(version, { onSuccess: (model) => go(model, version) });
    setValue(to);
    setOpen(true);
  };
  const submit = (words: string) => {
    setValue(words);
    setOpen(false);
    if (words !== q || s.browsing) s.search(words);
  };
  const pick = ({ word, model }: Row) => (model ? go(model.id) : submit(word ?? raw));
  const nav = useSuggestNav({ matches: rows, open: shown, onPick: (r) => pick(r as Row), onClose: () => setOpen(false), resetKey: value });
  useDismiss(wrap, () => setOpen(false), open, { escape: false });
  return (
    <div ref={wrap} className="relative min-w-0 flex-1">
      <div className="flex h-11 items-center rounded-lg border border-line bg-canvas pr-1 transition-colors focus-within:border-brand-500 hover:border-line-strong hover:focus-within:border-brand-500">
      <Search size={17} aria-hidden className="ml-3.5 shrink-0 text-faint" />
      <input ref={input} value={value} aria-label="Search CivitAI" placeholder="Search CivitAI" autoComplete="off" spellCheck={false} enterKeyHint="search" className="h-full min-w-0 flex-1 bg-transparent px-3 text-base text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none"
        {...nav.ariaProps} aria-controls={shown ? "civitai-suggestions" : undefined} aria-activedescendant={shown && nav.active >= 0 ? `civitai-suggestion-${nav.active}` : undefined}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => { if (!nav.onKeyDown(e) && e.key === "Enter") submit(raw); }}
        onClick={() => setOpen(true)}
        onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget)) setOpen(false); }} />
      {value && <button type="button" aria-label="Clear search" onClick={() => { setValue(""); setOpen(false); if (q) s.put({ q: null, view: "all" }); input.current?.focus(); }} className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted hover:text-neutral-100"><X size={16} /></button>}
        {end && <><span aria-hidden className="ml-1 h-5 w-px shrink-0 bg-line-strong" />{end}</>}
      </div>
      {shown && (
        <ul id="civitai-suggestions" role="listbox" aria-label="Suggestions" className="absolute inset-x-0 z-20 mt-1.5 max-h-[min(34rem,70vh)] overflow-y-auto rounded-xl bg-surface p-1.5 shadow-2xl shadow-black/60 ring-1 ring-white/10">
          {rows.map((r, i) => (
            <li key={r._id} id={`civitai-suggestion-${i}`} role="option" aria-selected={i === nav.active}
              onMouseMove={() => nav.setActive(i)}
              // Before the box loses its focus, which closes the list.
              onMouseDown={(e) => { e.preventDefault(); if (!e.button) pick(r); }}
              className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 text-sm max-md:min-h-11", i === nav.active && "bg-white/[0.06]", r.model ? "py-1.5" : "min-h-9",
                r.model && !rows[i - 1]?.model && "mt-1")}>
              {r.model ? <ModelRow model={r.model} /> : r.word ? <Completed word={r.word} typed={typed} />
                : <><Glass /><span className="min-w-0 truncate text-neutral-50">{r.raw ? <><span className="text-muted">Search for </span>{r.raw}</> : ALL[kind]}</span></>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** As wide as a model's picture, so all names start in one line. */
const Glass = () => <span className="grid w-9 shrink-0 place-items-center text-faint"><Search size={15} aria-hidden /></span>;

/** The word, what is still to be typed of it brighter. */
function Completed({ word, typed }: { word: string; typed: string }) {
  const at = ` ${word}`.indexOf(` ${typed.toLowerCase()}`);
  return (
    <>
      <Glass />
      <span className="min-w-0 truncate font-medium text-neutral-50">
        {at < 0 ? word : <>{word.slice(0, at)}<span className="font-normal text-muted">{word.slice(at, at + typed.length)}</span>{word.slice(at + typed.length)}</>}
      </span>
    </>
  );
}

function ModelRow({ model }: { model: CivitaiTile }) {
  return (
    <>
      <span className="h-12 w-9 shrink-0 overflow-hidden rounded-md bg-raised">
        {model.cover && <img src={model.cover.thumb} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover object-[50%_20%]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate leading-5 text-neutral-50">{model.name}</span>
        <span className="mt-0.5 flex items-center gap-3 text-xs text-muted">
          <Figure Icon={Download} n={model.stats.downloads} name="downloads" />
          <Figure Icon={ThumbsUp} n={model.stats.likes} name="likes" />
          {model.creator && <span className="min-w-0 truncate">{model.creator.name}</span>}
          {model.have && <span className="inline-flex shrink-0 items-center gap-1 text-neutral-200"><Check size={12} aria-hidden /><span className="sr-only">Installed: </span>{model.have}</span>}
        </span>
      </span>
    </>
  );
}
