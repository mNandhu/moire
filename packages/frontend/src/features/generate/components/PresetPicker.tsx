import type { ComponentProps } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/cn";
import { Picker } from "@/components/ui/Picker";
import { presetChoice, presetOptions, NONE, type PresetLike } from "@/features/generate/lib/presetOptions";

/**
 * A picker over saved presets: None, each preset, New. A preset a layer
 * still points at after it was deleted shows faded. `presets` are the ones
 * that can be picked here; `loaded` says they have arrived.
 */
export function PresetPicker<P extends PresetLike>({
  presets,
  loaded,
  value,
  onPick,
  onNew,
  "aria-label": ariaLabel,
  placeholder,
  noneLabel,
  noneDetail,
  showText,
  trigger,
  plain,
  portal,
}: {
  presets: readonly P[];
  loaded: boolean;
  /** The selected preset's id. */
  value: string | undefined;
  /** A preset, or null for None. */
  onPick: (p: P | null) => void;
  onNew: () => void;
  "aria-label": string;
  placeholder?: string;
  /** None's own name ("None" by default). */
  noneLabel?: string;
  /** What None means, beside it. */
  noneDetail?: string;
  /** Each preset's text beside its name. */
  showText?: boolean;
  /** As `Picker`'s, filling the picker's width. */
  trigger?: ComponentProps<typeof Picker>["trigger"];
  /** The preset's name as text to click, in no box: beside the prompt, where
   * a field for each would crowd what they are set on. */
  plain?: boolean;
  /** As `Picker`'s, inside something that clips. */
  portal?: boolean;
}) {
  return (
    <Picker
      aria-label={ariaLabel}
      value={value ?? NONE}
      options={presetOptions(presets, value, loaded, { noneLabel, noneDetail, showText })}
      placeholder={placeholder}
      onChange={(v) => {
        const choice = presetChoice(presets, v);
        if (!choice) return;
        if ("create" in choice) onNew();
        else if ("none" in choice) onPick(null);
        else onPick(choice.preset);
      }}
      className={plain ? "min-w-0 max-w-full" : "w-full"}
      trigger={trigger ?? (plain ? ({ open, label }) => <PlainTrigger open={open} label={label} placeholder={placeholder ?? noneLabel ?? "None"} picked={!!value} /> : undefined)}
      portal={portal}
      fill={!!trigger}
    />
  );
}

function PlainTrigger({ open, label, placeholder, picked }: { open: boolean; label: string | null; placeholder: string; picked: boolean }) {
  return (
    <span className={cn("-ml-1.5 flex min-h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs [@media(pointer:coarse)]:min-h-10 hover:bg-line hover:text-neutral-100", open && "bg-line", picked ? "text-neutral-200" : "text-muted")}>
      <span className="min-w-0 text-left [overflow-wrap:anywhere]">{label ?? placeholder}</span>
      <ChevronDown size={14} aria-hidden className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />
    </span>
  );
}

/** Beside a plain picker: opens the picked preset. */
export function EditPreset({ of, onClick }: { /** The picker's name: "Prefix preset". */ of: string; onClick: () => void }) {
  return (
    <Button size="iconSm" variant="ghost" aria-label={`Edit ${of}`} onClick={onClick} className="w-6 shrink-0 text-faint [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10">
      <Pencil size={12} />
    </Button>
  );
}
