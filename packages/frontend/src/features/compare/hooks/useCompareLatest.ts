import { useLiveSteps } from "@/lib/stepList";
import { usePinned } from "../lib/pin";
import { useOpenCompare } from "./useOpenCompare";

/** Holds the pinned image against the newest one of the page's `list`;
 * undefined while there is none. */
export function useCompareLatest(list: string): (() => void) | undefined {
  const [pin] = usePinned();
  const open = useOpenCompare();
  const items = useLiveSteps(list);
  const latest = pin && items?.filter((x) => x._id !== pin.id).pop();
  return latest ? () => open([pin.id, latest._id], { name: list, items: items! }) : undefined;
}
