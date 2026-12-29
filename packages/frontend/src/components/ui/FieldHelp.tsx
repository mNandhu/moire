import { CircleHelp } from "lucide-react";
import { Tooltip } from "./Tooltip";

/**
 * A small mark beside a field's label that says what the field is for, on
 * hover or a tap, with examples drawn as tags. Left out of the Tab order, so
 * a form still goes field to field; a screen reader finds the text in its name.
 */
export function FieldHelp({ label, text, examples = [] }: { label: string; text: string; examples?: readonly string[] }) {
  return (
    <Tooltip
      side="up"
      content={
        <>
          {text}
          {examples.length > 0 && (
            <span className="mt-2 flex flex-wrap gap-1">
              {examples.map((x) => (
                <span key={x} className="break-all rounded border border-line-strong bg-canvas px-1.5 py-0.5 text-xs text-neutral-200">{x}</span>
              ))}
            </span>
          )}
        </>
      }
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={`About ${label}: ${[text, examples.length ? `For example ${examples.join(", ")}.` : ""].join(" ").trim()}`}
        // Safari doesn't focus a tapped button, and focus is what opens it there.
        onClick={(e) => e.currentTarget.focus()}
        className="relative cursor-help rounded-full text-faint transition-colors after:absolute after:-inset-2 hover:text-neutral-200 focus:text-neutral-200"
      >
        <CircleHelp size={13} />
      </button>
    </Tooltip>
  );
}
