import { plural } from "@/lib/format";
import { useRef, useState } from "react";
import { X } from "lucide-react";
import { useToast } from "@/components/ui/Toasts";
import { displayWord } from "@/features/generate/lib/compose";
import { withoutTerms } from "@/features/generate/lib/prompt/promptRepeats";
import { Tooltip } from "@/components/ui/Tooltip";

/** Under a layer (the Prefix, a character): the prompt's tags that layer
 * already sends, with a way to take them out of the prompt (Undo in the
 * toast). Closed, it stays closed for those same tags. */
export function PromptRepeats({
  repeats,
  prompt,
  onPrompt,
}: {
  /** As written in the prompt (`prefixRepeats`, `tagRepeats`). */
  repeats: readonly string[];
  prompt: string;
  onPrompt: (text: string) => void;
}) {
  const toast = useToast();
  const [closed, setClosed] = useState<string | null>(null);
  // The prompt as it stands when Undo is clicked, not when the toast opened.
  const latest = useRef(prompt);
  latest.current = prompt;
  const key = repeats.join("\n").toLowerCase();
  if (!repeats.length || closed === key) return null;
  const remove = () => {
    const before = prompt;
    const { text, removed } = withoutTerms(prompt, repeats);
    onPrompt(text);
    toast.push(`Removed ${plural(removed, "tag")} from the prompt`, {
      type: "success",
      action: {
        label: "Undo",
        // Edited since: put the tags back in front rather than lose the edit.
        onClick: () => onPrompt(latest.current === text ? before : [...repeats, latest.current].filter(Boolean).join(", ")),
      },
    });
  };
  return (
    <div className="mb-1 mt-1.5 flex items-center gap-2.5 rounded-lg border border-amber-700/40 bg-amber-950/20 px-2.5 py-1.5 text-xs text-neutral-300">
      <span className="min-w-0 flex-1 truncate">
        Also in the prompt:{" "}
        {repeats.map((r, i) => (
          <span key={r}>
            {i > 0 && ", "}
            {/* A character tag's escaped parentheses are prompt syntax, not its name. */}
            <span className="text-amber-200">{displayWord(r.replace(/\\([()])/g, "$1"))}</span>
          </span>
        ))}
      </span>
      <button type="button" onClick={remove} className="shrink-0 text-brand-300 hover:text-brand-200">
        Remove from prompt
      </button>
      <Tooltip content="Keep them" bubble className="shrink-0">
        <button
          type="button"
          onClick={() => setClosed(key)}
          aria-label="Keep them"
          className="rounded p-0.5 text-muted hover:bg-line hover:text-neutral-100"
        >
          <X size={13} />
        </button>
      </Tooltip>
    </div>
  );
}
