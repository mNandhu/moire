import { useLocation } from "react-router-dom";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";

/** Whether the pinned image sits in the page (`docked`): Generate's output
 * column has a place for it (`has`), once it is a column, until it is detached
 * or dragged out. Everywhere else it floats. */
export function usePinDocked() {
  const { pathname, search } = useLocation();
  const column = useMediaQuery("(min-width: 1024px)");
  const [wanted, setDocked] = useLocalPref("moire.compare.pinDocked", true);
  const has = column && pathname === "/generate" && new URLSearchParams(search).get("mode") !== "conversation";
  return { has, docked: has && wanted, setDocked };
}
