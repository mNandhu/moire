import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { linkTarget, type LinkTarget } from "../lib/civitai";

/** The installed file a CivitAI version is being looked for, kept in the
 * address from page to page. */
export function useLinking(): LinkTarget | null {
  const raw = useSearchParams()[0].get("link");
  return useMemo(() => linkTarget(raw), [raw]);
}
