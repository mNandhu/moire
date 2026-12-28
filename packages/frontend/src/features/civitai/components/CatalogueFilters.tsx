import { useState } from "react";
import { Picker, Input } from "@/components/ui";
import { PanelSection } from "@/features/generate/components/models/PanelSection";
import { CATEGORY_ICONS } from "../lib/categoryIcons";
import { CATEGORIES, FORMATS, HIDES, MADE } from "../lib/civitai";
import type { CatalogueState } from "../hooks/useCatalogueState";
import { Choice } from "./Choice";

/** What narrows a search down, in a panel beside its results; on a phone
 * above them. */
export function CatalogueFilters({ s }: { s: CatalogueState }) {
  const { kind, tag, made, format, by, hide = [] } = s.query;
  const categories = CATEGORIES[kind];
  const flip = (list: readonly string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  // Those picked from the rest are rows as well.
  const bases = [...s.own, ...s.base.filter((b) => !s.own.includes(b))];
  const rest = s.others.filter((b) => !s.base.includes(b));
  return (
    <aside aria-label="Filters" className="mb-5 w-full divide-y divide-line rounded-xl border border-white/5 bg-surface shadow-panel lg:sticky lg:top-20 lg:mb-0 lg:max-h-[calc(100dvh-6rem)] lg:w-64 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:[scrollbar-width:thin]">
      <PanelSection title="Base model" action={s.base.length > 0 && <Clear label="Any base model" onClick={() => s.setBase([])}>Any</Clear>}>
        <div className="py-1.5">
          {bases.map((b) => <Choice key={b} on={s.base.includes(b)} onClick={() => s.setBase(flip(s.base, b))}>{b}</Choice>)}
          {rest.length > 0 && (
            <Picker value="" aria-label="Other base models" searchable portal className="w-full" fill options={rest.map((b) => ({ value: b, label: b }))} onChange={(b) => s.setBase([...s.base, b])}
              trigger={() => <span className="flex min-h-9 items-center px-4 text-sm text-muted hover:text-neutral-100 max-md:min-h-11">{bases.length ? "More" : "Choose"}</span>} />
          )}
        </div>
      </PanelSection>
      <PanelSection title="Category">
        <div className="py-1.5">
          {categories.map((c) => <Choice key={c.value} Icon={CATEGORY_ICONS[c.value]} on={tag === c.value} onClick={() => s.put({ tag: tag === c.value ? null : c.value })}>{c.label}</Choice>)}
          <Typed key={`tag ${tag}`} label="Tag" value={categories.some((c) => c.value === tag) ? "" : (tag ?? "")} onCommit={(t) => s.put({ tag: t || null })} />
        </div>
      </PanelSection>
      {kind === "checkpoint" && (
        <PanelSection title="Type">
          <div className="py-1.5">{MADE.map((m) => <Choice key={m.value} on={made === m.value} onClick={() => s.put({ made: made === m.value ? null : m.value })}>{m.label}</Choice>)}</div>
        </PanelSection>
      )}
      {kind === "checkpoint" && (
        <PanelSection title="File format">
          <div className="py-1.5">{FORMATS.map((f) => <Choice key={f.value} on={format === f.value} onClick={() => s.put({ format: format === f.value ? null : f.value })}>{f.label}</Choice>)}</div>
        </PanelSection>
      )}
      <PanelSection title="Creator"><div className="py-1.5"><Typed key={`by ${by}`} label="Creator" value={by ?? ""} onCommit={(b) => s.put({ by: b || null })} /></div></PanelSection>
      <PanelSection title="Availability">
        <div className="py-1.5">{HIDES.map((h) => <Choice key={h.value} on={hide.includes(h.value)} onClick={() => s.put({ hide: flip(hide, h.value).join(",") || null })}>{h.label}</Choice>)}</div>
      </PanelSection>
    </aside>
  );
}

const Clear = ({ label, onClick, children }: { label: string; onClick: () => void; children: string }) => (
  <button type="button" aria-label={label} onClick={onClick} className="shrink-0 px-1 text-xs text-brand-300 hover:text-brand-200">{children}</button>
);

/** Something typed, taken on Enter or on leaving it. */
function Typed({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  const commit = () => { if (text.trim() !== value) onCommit(text.trim()); };
  return (
    <div className="px-3 py-1.5">
      <Input aria-label={label} placeholder={label} value={text} autoComplete="off" spellCheck={false} className="h-9 text-sm"
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
    </div>
  );
}
