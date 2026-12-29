import { useRef, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { Popover } from "@/components/ui/Popover";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { plural } from "@/lib/format";
import { TOUCH } from "@/lib/screen";
import type { PromptChange } from "../lib/prompt/promptChange";

/** The most changes listed; the rest are counted. */
const LISTED = 12;

/** What a button over the Prompt would change, tag by tag. */
export function PromptChanges({ title, changes }: { title: string; changes: readonly PromptChange[] }) {
  const more = changes.length - LISTED;
  return (
    <div className="max-w-[20rem]">
      <p>{title}</p>
      {changes.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {changes.slice(0, LISTED).map((c, i) => (
            <li key={i} className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
              <span className="text-rose-300 line-through decoration-rose-300/50">{c.from}</span>
              {c.to && (
                <>
                  <ArrowRight size={12} aria-label="becomes" className="mt-0.5 shrink-0 text-faint" />
                  <span className="text-emerald-300">{c.to}</span>
                </>
              )}
              {c.why && <span className="text-faint">{c.why}</span>}
            </li>
          ))}
          {more > 0 && <li className="text-faint">{plural(more, "more", "more")}</li>}
        </ul>
      )}
    </div>
  );
}

/** A button that changes the Prompt, with what it would change on hover. Where
 * nothing hovers, a tap shows that first, with Apply under it. */
export function PromptChangeButton({ label, icon, title, changes, onApply }: {
  label: string; icon: ReactNode; title: string; changes: readonly PromptChange[]; onApply: () => void;
}) {
  const touch = useMediaQuery(TOUCH);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const list = <PromptChanges title={title} changes={changes} />;
  if (!touch) {
    return (
      <Tooltip content={list}>
        <Button size="sm" variant="ghost" onClick={onApply}>{icon} {label}</Button>
      </Tooltip>
    );
  }
  return (
    <>
      <Button ref={anchor} size="sm" variant="ghost" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>{icon} {label}</Button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label={label} end className="space-y-3 p-3">
        {list}
        <Button variant="primary" className="min-h-10 w-full" onClick={() => { setOpen(false); onApply(); }}>Apply</Button>
      </Popover>
    </>
  );
}
