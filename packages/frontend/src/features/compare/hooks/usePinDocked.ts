import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { STATUS_KEY, type ComfyStatus } from "@/features/generate/lib/generate";

/** Whether the pinned image sits in the page (`docked`): Generate's output
 * column has a place for it (`has`; only Manual shows one), once it is a column, until it is detached
 * or dragged out. Everywhere else it floats. */
export function usePinDocked() {
  const { pathname, search } = useLocation();
  const column = useMediaQuery("(min-width: 1024px)");
  const [wanted, setDocked] = useLocalPref("moire.compare.pinDocked", true);
  // Generate's own read of it: without a ComfyUI there is no output column.
  const { data: noComfy } = useQuery({ queryKey: STATUS_KEY, enabled: false, select: (s: ComfyStatus) => !s.configured });
  const has = column && !noComfy && pathname === "/generate" && !new URLSearchParams(search).get("mode");
  return { has, docked: has && wanted, setDocked };
}
