import { useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Check, Search, X } from "lucide-react";
import { Input } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useDismiss } from "@/hooks/useDismiss";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSuggestNav } from "@/features/tags/hooks/useSuggestNav";
import { useLinking } from "../hooks/useLinking";
import { civitaiAddress, civitaiHref, downloadAddress, modelOf, short, useSuggestions, type CivitaiKind, type CivitaiTile, type FromList } from "../lib/civitai";

type Row = { _id: string; count: number; word?: string; model?: CivitaiTile };

/** The catalogue's search: words to go on with as they are typed, and the
 * models that fit, each leading to its page. */
export function CatalogueSearch({ kind, base, value, onChange }: { kind: CivitaiKind; base: string | null; value: string; onChange: (v: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const typed = useDebouncedValue(value.trim(), 200);
  const { data } = useSuggestions({ kind, base, q: typed }, open);
  const rows: Row[] = useMemo(() => [
    ...(data?.words ?? []).map((word) => ({ _id: `word:${word}`, count: 0, word })),
    ...(data?.models ?? []).map((model) => ({ _id: `model:${model.id}`, count: 0, model })),
  ], [data]);
  const shown = open && !!value.trim() && rows.length > 0;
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
    onChange(to);
    setOpen(true);
  };
  const pick = ({ word, model }: Row) => {
    if (model) return go(model.id);
    onChange(word!);
    setOpen(false);
  };
  const nav = useSuggestNav({ matches: rows, open: shown, onPick: (r) => pick(r as Row), onClose: () => setOpen(false), enter: "moved", resetKey: value, start: -1 });
  useDismiss(wrap, () => setOpen(false), open, { escape: false });
  return (
    <div ref={wrap} className="relative min-w-0 flex-1">
      <Search size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint" />
      <Input ref={input} value={value} aria-label="Search CivitAI" placeholder="Search CivitAI" autoComplete="off" spellCheck={false} className="h-11 px-10 text-base"
        {...nav.ariaProps} aria-controls={shown ? "civitai-suggestions" : undefined} aria-activedescendant={shown && nav.active >= 0 ? `civitai-suggestion-${nav.active}` : undefined}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => { if (!nav.onKeyDown(e) && e.key === "Enter") setOpen(false); }}
        onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget)) setOpen(false); }} />
      {value && <button type="button" aria-label="Clear search" onClick={() => { onChange(""); setOpen(false); input.current?.focus(); }} className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-muted hover:text-neutral-100"><X size={16} /></button>}
      {shown && (
        <ul id="civitai-suggestions" role="listbox" aria-label="Suggestions" className="absolute inset-x-0 z-20 mt-1 max-h-[60vh] overflow-y-auto rounded-lg border border-line-strong bg-raised py-1 shadow-xl shadow-black/40">
          {rows.map((r, i) => (
            <li key={r._id} id={`civitai-suggestion-${i}`} role="option" aria-selected={i === nav.active}
              onMouseMove={() => nav.setActive(i)}
              // Before the box loses its focus, which closes the list.
              onMouseDown={(e) => { e.preventDefault(); if (!e.button) pick(r); }}
              className={cn("flex cursor-pointer items-center gap-3 px-3.5 text-sm max-md:min-h-11", i === nav.active && "bg-line", r.model ? "py-1" : "py-1.5",
                r.model && rows[i - 1]?.word && "mt-1 border-t border-line pt-2")}>
              {r.model ? <ModelRow model={r.model} /> : <Completed word={r.word!} typed={typed} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The word, what is still to be typed of it brighter. */
function Completed({ word, typed }: { word: string; typed: string }) {
  const at = ` ${word}`.indexOf(` ${typed.toLowerCase()}`);
  return (
    <>
      <Search size={14} aria-hidden className="mx-2 shrink-0 text-faint" />
      <span className="min-w-0 truncate font-medium text-neutral-50">
        {at < 0 ? word : <>{word.slice(0, at)}<span className="font-normal text-muted">{word.slice(at, at + typed.length)}</span>{word.slice(at + typed.length)}</>}
      </span>
    </>
  );
}

function ModelRow({ model }: { model: CivitaiTile }) {
  return (
    <>
      <span className="h-10 w-[30px] shrink-0 overflow-hidden rounded bg-surface">
        {model.cover && <img src={model.cover.thumb} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover object-[50%_20%]" />}
      </span>
      <span className="min-w-0 flex-1 truncate text-neutral-100">{model.name}</span>
      {model.have && <Check size={14} aria-label="Installed" className="shrink-0" />}
      <span className="shrink-0 text-xs tabular-nums text-muted">{short(model.stats.downloads)}<span className="sr-only"> downloads</span></span>
    </>
  );
}
