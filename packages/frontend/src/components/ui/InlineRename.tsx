import { useRef, useState, type ReactNode } from "react";
import { Check, Pencil } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * A name shown as text with a pencil. The pencil makes the name itself
 * editable in place: same text, same place, no box, only a caret and a faint
 * underline; the pencil turns into a tick that keeps it. Enter or leaving it
 * keeps it too, Escape drops it. `onCommit` gets the trimmed text once per
 * edit (empty included: the caller decides what that means). `reset` adds a
 * button beside it while editing, as for an auto name. `startEditing` opens
 * straight into the edit (a menu's Rename), and `onDone` is told when it
 * ends either way.
 */
export function InlineRename({
  value,
  view,
  onCommit,
  label,
  reset,
  className,
  textClassName,
  iconSize = 14,
  startEditing = false,
  onDone,
  from,
}: {
  value: string;
  /** What the edit starts from, when not the name itself (a stand-in for one). */
  from?: string;
  /** How the name is drawn while it isn't edited, when not as plain text. */
  view?: ReactNode;
  onCommit: (name: string) => void;
  /** What is named: the field is "<label> name", the pencil "Rename <label>". */
  label: string;
  reset?: { label: string; onReset: () => void } | null;
  className?: string;
  /** The name's own text, `truncate` in a narrow row; the edit keeps it. */
  textClassName?: string;
  iconSize?: number;
  startEditing?: boolean;
  onDone?: () => void;
}) {
  const [editing, setEditing] = useState(startEditing);
  const [draft, setDraft] = useState(from ?? value);
  // Enter, Escape or the tick closes the edit, and its blur on unmount must
  // not commit a second time (or after an Escape).
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    setEditing(false);
    onDone?.();
  };
  const commit = () => {
    if (closed.current) return;
    close();
    onCommit(draft.trim());
  };
  const icon = "shrink-0 rounded p-1 text-muted hover:bg-raised hover:text-neutral-100";
  if (editing) {
    return (
      <span
        key="edit"
        className={cn("flex min-w-0 items-center gap-2", className)}
        // Leaving the name and its buttons, not moving between them.
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) commit();
        }}
      >
        <input
          autoFocus
          onFocus={(e) => { const end = e.currentTarget.value.length; e.currentTarget.setSelectionRange(end, end); }}
          aria-label={`${label.charAt(0).toUpperCase()}${label.slice(1)} name`}
          value={draft}
          size={Math.max(draft.length, 1)}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Whatever takes the focus next isn't pressed by this key.
              e.preventDefault();
              commit();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              close();
            }
          }}
          className={cn(
            "min-w-[2ch] max-w-full border-0 border-b border-dashed border-brand-400/60 bg-transparent p-0 text-inherit outline-none [field-sizing:content] [font:inherit] focus-visible:shadow-none",
            textClassName,
          )}
        />
        <button
          type="button"
          aria-label={`Done renaming ${label}`}
          // Keeps the name's blur from committing first.
          onMouseDown={(e) => e.preventDefault()}
          onClick={commit}
          className={cn(icon, "text-brand-300 hover:text-brand-200")}
        >
          <Check size={iconSize} />
        </button>
        {reset && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              close();
              reset.onReset();
            }}
            className="min-w-0 text-left text-xs font-normal tracking-normal text-muted [overflow-wrap:anywhere] hover:text-neutral-100"
          >
            {reset.label}
          </button>
        )}
      </span>
    );
  }
  return (
    <span key="view" className={cn("flex min-w-0 items-center gap-2", className)}>
      <span className={textClassName}>{view ?? value}</span>
      <button
        type="button"
        aria-label={`Rename ${label}`}
        onClick={() => {
          closed.current = false;
          setDraft(from ?? value);
          setEditing(true);
        }}
        className={icon}
      >
        <Pencil size={iconSize} />
      </button>
    </span>
  );
}
