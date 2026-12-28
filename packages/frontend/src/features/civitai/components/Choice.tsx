import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Picker } from "@/components/ui";
import { cn } from "@/lib/cn";
import { ANY, type CatalogueState } from "../hooks/useCatalogueState";

/** One of a few plain-text choices. */
export const Choice = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={cn("min-h-8 text-left transition-colors max-md:min-h-10 [@media(pointer:coarse)]:min-h-10", on ? "text-neutral-50" : "text-muted hover:text-neutral-100")}>
    {children}
  </button>
);

/** The base models: any, the user's own, then the rest in a list. */
export function BaseChoices({ s }: { s: CatalogueState }) {
  const other = s.base !== ANY && !s.own.includes(s.base) ? s.base : "";
  return (
    <>
      {[ANY, ...s.own].map((b) => <Choice key={b} on={s.base === b} onClick={() => s.put({ base: b })}>{b === ANY ? "Any base model" : b}</Choice>)}
      <Picker value={other} aria-label="Other base model" searchable options={s.others.map((b) => ({ value: b, label: b }))} onChange={(b) => s.put({ base: b })}
        trigger={() => <span className={cn("inline-flex min-h-8 items-center gap-1 transition-colors hover:text-neutral-100", other ? "text-neutral-50" : "text-muted")}>{other || "Other"}<ChevronDown size={14} /></span>} />
    </>
  );
}
