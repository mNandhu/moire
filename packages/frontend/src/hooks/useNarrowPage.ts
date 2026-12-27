import { useLocalPref } from "./useLocalPref";
import { useMediaQuery } from "./useMediaQuery";

/** Whether the page's own column is too narrow for two panes: a phone, or a
 * small window with the sidebar (240 px open, 64 folded) taking its share. */
export function useNarrowPage(): boolean {
  const [folded] = useLocalPref("sidebar:collapsed", false);
  const besideFolded = useMediaQuery("(max-width: 783px)");
  const besideOpen = useMediaQuery("(max-width: 959px)");
  return folded ? besideFolded : besideOpen;
}
