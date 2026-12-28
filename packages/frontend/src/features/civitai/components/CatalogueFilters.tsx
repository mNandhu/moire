import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/cn";
import { PERIODS, PURPOSES } from "../lib/civitai";
import type { CatalogueState } from "../hooks/useCatalogueState";
import { BaseChoices, Choice } from "./Choice";

/** What narrows a search down, beside its results; on a phone above them,
 * while `open`. */
export function CatalogueFilters({ s, open, onBrowse }: { s: CatalogueState; open: boolean; onBrowse: () => void }) {
  return (
    <aside aria-label="Filters" className={cn("grid w-full grid-cols-2 gap-x-4 gap-y-5 pb-5 text-sm lg:sticky lg:top-20 lg:flex lg:w-40 lg:shrink-0 lg:flex-col lg:self-start", !open && "max-lg:hidden")}>
      <button type="button" onClick={onBrowse} className="col-span-2 -ml-1 inline-flex min-h-8 items-center gap-1 text-muted hover:text-neutral-100"><ChevronLeft size={15} /> Browse</button>
      <Group title="Base model"><BaseChoices s={s} /></Group>
      {s.query.kind === "lora" && (
        <Group title="For">
          <Choice on={!s.purpose} onClick={() => s.put({ for: null })}>Everything</Choice>
          {PURPOSES.map((p) => <Choice key={p.value} on={s.purpose === p.value} onClick={() => s.put({ for: p.value })}>{p.label}</Choice>)}
        </Group>
      )}
      <Group title="From">
        <Choice on={!s.period} onClick={() => s.put({ period: null })}>All time</Choice>
        {PERIODS.map((p) => <Choice key={p.value} on={s.period === p.value} onClick={() => s.put({ period: p.value })}>{p.label}</Choice>)}
      </Group>
      <Group title="Sort">
        {s.sorts.map((o) => <Choice key={o.value} on={s.sort === o.value} onClick={() => s.put({ sort: o.value })}>{o.label}</Choice>)}
      </Group>
    </aside>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section role="group" aria-label={title}>
    <h2 className="mb-0.5 text-xs font-medium text-faint">{title}</h2>
    <div className="flex flex-col items-start">{children}</div>
  </section>
);
