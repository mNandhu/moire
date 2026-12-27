import { cn } from "@/lib/cn";
import { Picker, type PickerOption } from "@/components/ui";
import { useProfileEdit } from "../../hooks/useProfileEdit";
import { useModelProfiles } from "../../lib/generate";

const NONE = "\u0000none";

/** The base models there are, those built on another under it. */
export function useBaseOptions(): PickerOption[] {
  const { data } = useModelProfiles();
  return (data?.bases ?? []).map((b) => ({ value: b.name, label: b.name, detail: b.parent ? `on ${b.parent}` : undefined }));
}

/** The first row: the way back to none picked, or, with a search nothing
 * matches, a base model of that name. */
const first = (options: readonly PickerOption[], none: string) => (query: string): PickerOption => added(options)(query) ?? { value: NONE, label: none };
const added = (options: readonly PickerOption[]) => (query: string): PickerOption | undefined =>
  query && !options.some((o) => o.label.toLowerCase().includes(query.toLowerCase())) ? { value: query, label: `Add "${query}"` } : undefined;

/** One base model, for a checkpoint. */
export function BasePicker({ value, none, placeholder = "Choose", onChange }: {
  value: string | null;
  placeholder?: string;
  /** What none picked comes to. */
  none: string;
  onChange: (base: string | null) => void;
}) {
  const options = useBaseOptions();
  return (
    <Picker aria-label="Base model" value={value ?? ""} options={options} searchable className="w-full" placeholder={placeholder}
      pinned={first(options, none)} onChange={(v) => onChange(v === NONE ? null : v)} />
  );
}

/** The base models something works with; none picked reads as `none`. */
export function BasesPicker({ value, none, unset, onChange, label }: {
  value: readonly string[];
  /** Shown while nothing is picked either way, `none` included. */
  unset?: string;
  none: string;
  onChange: (bases: string[]) => void;
  label: string;
}) {
  const options = useBaseOptions();
  return (
    <Picker aria-label={label} value={value.length || unset ? value : [NONE]} options={options} searchable className="w-full" placeholder={unset ?? none}
      pinned={first(options, none)}
      onChange={(v) => onChange(v === NONE ? [] : value.includes(v) ? value.filter((b) => b !== v) : [...value, v])} />
  );
}

export const SET_BASE = "Set base model";

/** The base model of a tile that has none, set right there. */
export function SetBase({ kind, file, name, className = "text-xs" }: { kind: "checkpoint" | "lora"; file: string; name: string; className?: string }) {
  const options = useBaseOptions();
  const edit = useProfileEdit(kind, file);
  return (
    <Picker portal aria-label={`${SET_BASE} of ${name}`} value="" options={options} searchable pinned={added(options)}
      listClassName={{ pop: "w-60" }} onChange={(v) => edit({ bases: [v] })}
      trigger={() => <span className={cn("-my-2 block py-2 max-md:-my-3 max-md:py-3 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:py-3 text-amber-300 underline-offset-2 hover:text-amber-200 hover:underline", className)}>{SET_BASE}</span>} />
  );
}
