import type { ReactNode } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { Picker } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { CatalogueState } from "../hooks/useCatalogueState";

/** One row of a filter, ticked while it is on. */
export const Choice = ({ on, onClick, Icon, children }: { on: boolean; onClick: () => void; Icon?: LucideIcon; children: ReactNode }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={cn("flex min-h-9 w-full items-center gap-2.5 px-4 text-left text-sm transition-colors hover:bg-white/[0.04] max-md:min-h-11 [@media(pointer:coarse)]:min-h-11", on ? "text-neutral-50" : "text-muted hover:text-neutral-100")}>
    {Icon && <Icon size={15} aria-hidden className="shrink-0" />}
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {on && <Check size={15} aria-hidden className="shrink-0 text-brand-300" />}
  </button>
);

/** Several base models in one list, the user's own first: plain text at the
 * search bar's end. */
export function BasePicker({ s, className }: { s: CatalogueState; className?: string }) {
  const said = !s.base.length ? "Any base model" : s.base.length > 2 ? `${s.base.length} base models` : s.base.join(", ");
  const options = [
    ...s.own.map((b) => ({ value: b, label: b, group: "Yours" })),
    ...s.others.map((b) => ({ value: b, label: b, group: s.own.length ? "Others" : undefined })),
  ];
  return (
    <Picker value={s.base} aria-label="Base model" current={said} searchable align="right" className={className} options={options}
      onChange={(b) => s.setBase(s.base.includes(b) ? s.base.filter((x) => x !== b) : [...s.base, b])}
      footer={s.base.length > 0 && <button type="button" onClick={() => s.setBase([])} className="w-full px-3 py-2 text-left text-sm text-muted hover:text-neutral-100">Any base model</button>}
      trigger={({ open }) => (
        <span className={cn("flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors hover:text-neutral-50", open ? "text-neutral-50" : "text-neutral-300")}>
          <span className="max-w-24 truncate sm:max-w-56">{said}</span><ChevronDown size={15} className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />
        </span>
      )} />
  );
}
