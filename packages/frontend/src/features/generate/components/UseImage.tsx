import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui";
import { Popover } from "@/components/ui/Popover";
import { useLocalPref } from "@/hooks/useLocalPref";
import { cn } from "@/lib/cn";
import { TAKE_LABELS, TAKE_PARTS, type TakePart } from "../lib/takeRecipe";

const LAST = {
  parse: (raw: string) => {
    const kept = JSON.parse(raw) as unknown;
    return Array.isArray(kept) ? TAKE_PARTS.filter((p) => kept.includes(p)) : undefined;
  },
};
const ALL: TakePart[] = [...TAKE_PARTS];
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

function Cell({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn("h-8 rounded-lg text-xs font-medium transition-colors [@media(pointer:coarse)]:h-10",
        on ? "bg-brand-500/25 text-brand-100 hover:bg-brand-500/35" : "bg-canvas/50 text-muted hover:bg-line hover:text-neutral-100")}>
      {label}
    </button>
  );
}

/** Takes any parts of an image into the draft, each switched on or off.
 * Opens on the parts taken last. */
export function UseImage({ name, onTake, more }: {
  /** Its accessible name, where several stand together. */
  name?: string;
  onTake: (parts: TakePart[]) => void;
  /** Another thing to do with the image, under the parts. */
  more?: { label: string; onClick: () => void };
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [last, setLast] = useLocalPref<TakePart[]>("moire.generate.takeParts", ALL, LAST);
  const [parts, setParts] = useState(last);
  const all = parts.length === ALL.length;
  return (
    <>
      <button ref={anchor} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={name}
        onClick={() => {
          setParts(last);
          setOpen(!open);
        }}
        className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200">
        Use image
        <ChevronDown size={12} className={cn("transition-transform", open && "rotate-180")} />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Use image" takeFocus className="w-[21rem] p-2">
        <div className="grid grid-cols-4 gap-1">
          {TAKE_PARTS.map((part) => (
            <Cell key={part} on={parts.includes(part)} label={capital(TAKE_LABELS[part])}
              onClick={() => setParts(TAKE_PARTS.filter((p) => (p === part) !== parts.includes(p)))} />
          ))}
          {/* In the grid's columns, a row under the parts. */}
          <Button size="sm" variant="secondary" className="mt-1 [@media(pointer:coarse)]:h-10" onClick={() => setParts(all ? [] : ALL)}>{all ? "None" : "All"}</Button>
          <Button size="sm" variant="primary" className="col-span-3 mt-1 [@media(pointer:coarse)]:h-10" disabled={!parts.length} onClick={() => {
            setOpen(false);
            setLast(parts);
            onTake(parts);
          }}>Use</Button>
        </div>
        {more && (
          <Button size="sm" variant="ghost" className="mt-1 w-full" onClick={() => {
            setOpen(false);
            more.onClick();
          }}>{more.label}</Button>
        )}
      </Popover>
    </>
  );
}
