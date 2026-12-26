import { Picker, type PickerOption } from "@/components/ui";
import { useModelProfiles } from "../../lib/generate";

const NONE = "\u0000none";

/** The base models there are, those built on another under it. */
function useBaseOptions(): PickerOption[] {
  const { data } = useModelProfiles();
  return (data?.bases ?? []).map((b) => ({ value: b.name, label: b.name, detail: b.parent ? `on ${b.parent}` : undefined }));
}

/** The first row: the way back to none picked, or, with a search nothing
 * matches, a base model of that name. */
const first = (options: readonly PickerOption[], none: string) => (query: string): PickerOption =>
  query && !options.some((o) => o.label.toLowerCase().includes(query.toLowerCase()))
    ? { value: query, label: `Add "${query}"` }
    : { value: NONE, label: none };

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
export function BasesPicker({ value, none, onChange, label }: {
  value: readonly string[];
  none: string;
  onChange: (bases: string[]) => void;
  label: string;
}) {
  const options = useBaseOptions();
  return (
    <Picker aria-label={label} value={value.length ? value : [NONE]} options={options} searchable className="w-full" placeholder={none}
      pinned={first(options, none)}
      onChange={(v) => onChange(v === NONE ? [] : value.includes(v) ? value.filter((b) => b !== v) : [...value, v])} />
  );
}
