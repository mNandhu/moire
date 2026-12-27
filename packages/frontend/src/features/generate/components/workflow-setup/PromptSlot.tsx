import { plural } from "@/lib/format";
import { ChevronDown } from "lucide-react";
import { Button, Picker, Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { GeneratorSetup, GeneratorSlots } from "@/features/generate/lib/generate";
import { inputAt, pathKey, pickPrompt, pickerOptions, type Side } from "@/features/generate/lib/generatorSetup";

/** Positive or negative: the text the workflow had there (the default Base /
 * negative, editable), and the node Moiré writes it to. */
export function PromptSlot({
  setup,
  side,
  slots,
  onSlots,
  text,
  onText,
  offer,
}: {
  setup: GeneratorSetup;
  side: Side;
  slots: GeneratorSlots;
  onSlots: (s: GeneratorSlots) => void;
  text: string;
  onText: (t: string) => void;
  offer?: { tags: string[]; without: string };
}) {
  const path = slots[side];
  const at = inputAt(setup, path);
  const name = side === "positive" ? "Default prompt" : "Default negative";
  return (
    <section>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-[13px] font-medium text-neutral-200">{name}</h3>
        <div className="ml-auto flex min-w-0 items-center gap-3 text-xs">
          {path && slots.replace_links?.includes(side) && (
            <Tooltip content="This text is joined while the workflow runs. Writing here replaces the join with Moiré's prompt.">
              <span tabIndex={0} className="text-amber-200">Replaces a join</span>
            </Tooltip>
          )}
          <Picker
            aria-label={`Pick the ${side} prompt node`}
            value={path ? pathKey(path) : ""}
            options={pickerOptions(setup, side)}
            searchable
            checks={false}
            align="right"
            onChange={(v) => {
              const input = setup.text_inputs.find((t) => pathKey(t.path) === v);
              if (input) onSlots(pickPrompt(slots, side, input));
            }}
            trigger={({ open }) => (
              <span
                className={cn(
                  "inline-flex min-h-6 min-w-0 items-center gap-1 text-xs hover:text-neutral-100",
                  !path ? "text-amber-200" : open ? "text-neutral-100" : "text-muted",
                )}
              >
                <span className="truncate">{path ? `${at?.title ?? "Node"} #${path[0]}` : "Pick a node"}</span>
                <ChevronDown size={13} className="shrink-0" />
              </span>
            )}
          />
        </div>
      </div>
      <textarea
        aria-label={name}
        value={text}
        onChange={(e) => onText(e.target.value)}
        rows={side === "positive" ? 9 : 5}
        className="block w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs leading-relaxed text-neutral-200 outline-none focus-visible:border-brand-500/70"
      />
      {offer && offer.tags.length > 0 && text.trim() !== offer.without.trim() && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          <Tooltip content={offer.tags.join(", ")}>
            <span tabIndex={0}>
              {plural(offer.tags.length, "tag describes", "tags describe")} a character or outfit
            </span>
          </Tooltip>
          <Tooltip content="Generate's Character and Outfit layers add these at queue time, so the default prompt doesn't need them.">
            <Button size="sm" variant="ghost" onClick={() => onText(offer.without)}>
              Remove
            </Button>
          </Tooltip>
        </div>
      )}
    </section>
  );
}
