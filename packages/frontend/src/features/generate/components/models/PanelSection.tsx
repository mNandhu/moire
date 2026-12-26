import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useLocalPref } from "@/hooks/useLocalPref";
import { cn } from "@/lib/cn";

/** One part of a model page's panel: a heading that folds it (remembered for
 * every page) over ruled rows. `held`: open whatever the fold says. */
export function PanelSection({ title, heading, action, held, children }: {
  title: string;
  /** In place of the title, for the moment. */
  heading?: ReactNode;
  action?: ReactNode;
  held?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [folded, setFolded] = useLocalPref<string[]>("moire.models.folded", []);
  const open = held || !folded.includes(title);
  return (
    <section aria-label={title}>
      <div className="flex h-12 items-center gap-2 pr-3">
        <h2 className="min-w-0 flex-1 self-stretch">
          <button type="button" aria-expanded={open} aria-controls={id} disabled={held}
            onClick={() => setFolded(open ? [...folded, title] : folded.filter((t) => t !== title))}
            className="flex h-full w-full items-center gap-2 pl-4 text-left text-sm font-semibold text-neutral-200">
            <span className="truncate">{heading ?? title}</span>
            {!held && <ChevronDown size={15} className={cn("shrink-0 text-faint transition-transform", !open && "-rotate-90")} />}
          </button>
        </h2>
        {open && action}
      </div>
      <div id={id} hidden={!open} className="border-t border-line">{children}</div>
    </section>
  );
}

/** Ruled rows. */
export const Rows = ({ children }: { children: ReactNode }) => <dl className="divide-y divide-line">{children}</dl>;

/** A name and what it is: dim where it isn't the model's own. */
export const Row = ({ label, dim, children }: { label: ReactNode; dim?: boolean; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm">
    <dt className="shrink-0 text-muted">{label}</dt>
    <dd className={cn("min-w-0 truncate tabular-nums", dim ? "text-faint" : "text-neutral-100")}>{children}</dd>
  </div>
);
