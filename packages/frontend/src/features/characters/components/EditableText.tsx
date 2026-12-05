import { useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { cn } from "@/lib/cn";
import { Field, Input } from "@/components/ui/Input";

/**
 * A setting shown as its text, with a pencil that turns it into a text box.
 * `fallback` is what shows (and what editing starts from) while `value` is
 * empty: the name Moiré works out. Enter or leaving the box keeps the text;
 * Escape puts back what was there when editing began.
 */
export function EditableText({
  id,
  label,
  value,
  fallback,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  fallback: string | null;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const before = useRef(value);
  const shown = value || fallback;

  const start = () => {
    before.current = value;
    if (!value && fallback) onChange(fallback);
    setEditing(true);
  };

  return (
    <Field label={label} htmlFor={editing ? id : undefined}>
      {editing ? (
        <Input
          id={id}
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Enter") setEditing(false);
            if (e.key === "Escape") {
              // Not the dialog's Escape: only this edit is dropped.
              e.preventDefault();
              onChange(before.current);
              setEditing(false);
            }
          }}
        />
      ) : (
        <div className="group flex h-9 min-w-0 items-center gap-1">
          <span className={cn("min-w-0 truncate text-sm", shown ? "text-neutral-100" : "text-faint")}>
            {shown || "None"}
          </span>
          <button
            type="button"
            aria-label={`Edit ${label.toLowerCase()}`}
            onClick={start}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-raised hover:text-neutral-100"
          >
            <Pencil size={13} />
          </button>
        </div>
      )}
    </Field>
  );
}
