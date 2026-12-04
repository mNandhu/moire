import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

/** A settings page's one Save, at the page's end; while there is something
 * to save it is lit, with a note, and held at the bottom of the view. */
export function SaveBar({ dirty, saving, onSave }: { dirty: boolean; saving: boolean; onSave: () => void }) {
  return (
    <div className={cn("pointer-events-none z-10 flex justify-end", dirty && "sticky bottom-4")}>
      <div
        className={cn(
          "pointer-events-auto flex items-center gap-3 rounded-xl border py-1.5 pl-4 pr-1.5 transition-[border-color,background-color,box-shadow] duration-200",
          dirty
            ? "border-brand-500/40 bg-surface/95 shadow-[0_10px_30px_-12px_rgb(0_0_0/0.7)] backdrop-blur"
            : "border-transparent",
        )}
      >
        <span
          aria-hidden={!dirty}
          className={cn("text-sm text-muted transition-opacity", dirty ? "opacity-100" : "opacity-0")}
        >
          Unsaved changes
        </span>
        <Button variant="primary" onClick={onSave} disabled={!dirty} pending={saving}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

/** Back to the defaults for one part of a page (a draft until saved). */
export function ResetButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onClick} disabled={disabled}>
      <RotateCcw size={14} /> Reset to defaults
    </Button>
  );
}
