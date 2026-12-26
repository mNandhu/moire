import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useLocalPref } from "@/hooks/useLocalPref";
import { cn } from "@/lib/cn";
import type { Recipe } from "../lib/generate";

/** A character's LoRAs behind a heading, folded until asked for: there may be
 * one for every base model. Folded, it says what is inside: the only one's
 * name, or how many, and what isn't installed. `at` is the place that
 * remembers whether it is open. */
export function LoraFold({ recipe, at, title, refused, className, children }: {
  recipe: Recipe;
  at: "page" | "editor";
  title: string;
  /** ComfyUI turned one of them down. */
  refused?: boolean;
  /** The heading's own look. */
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useLocalPref(`moire.character.loras.${at}`, false);
  const own = recipe.loras.filter((l) => l.stem !== null);
  const gone = own.filter((l) => !l.file).length;
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="group flex min-h-7 w-full items-center gap-2 rounded text-left text-xs">
        <span className={cn("shrink-0 group-hover:text-neutral-100", className)}>{title}</span>
        <ChevronDown size={14} className={cn("shrink-0 text-faint transition-transform", !open && "-rotate-90")} />
        {!open && (
          <span className="ml-auto flex min-w-0 items-center gap-2">
            {refused && <span className="shrink-0 text-red-300">Refused by ComfyUI</span>}
            {gone > 0 && <span className="shrink-0 text-amber-200">{own.length > 1 ? `${gone} not installed` : "Not installed"}</span>}
            <span className={cn("min-w-0 truncate text-muted", own.length === 1 && "font-mono")}>{own.length === 1 ? own[0].stem : own.length || "None"}</span>
          </span>
        )}
      </button>
      <div id={id} hidden={!open} className="pt-1.5">{children}</div>
    </div>
  );
}
