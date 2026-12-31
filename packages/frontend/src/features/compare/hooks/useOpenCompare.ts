import { useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getBackgroundLocation, withBackgroundLocation } from "@/lib/backgroundLocation";
import { stepsState, type StepList } from "@/lib/stepList";
import { compareHref } from "../lib/compareUrl";

/** On the history entry of a Compare view opened from another page: Back goes
 * to it, where a pasted link has nowhere to go back to. */
export type CompareState = { compareOpened?: true };

/** To the gallery, as it was left if it is the page underneath. */
export function useToGallery(): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(() => {
    const under = getBackgroundLocation(location);
    navigate(under?.pathname === "/" ? under : "/");
  }, [navigate, location]);
}

/** Opens the Compare view on `ids`, over the page it is asked for on, or over
 * the page under the image view. `steps`: what its arrows walk the last image
 * through. */
export function useOpenCompare(): (ids: readonly string[], steps?: StepList) => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (ids, steps) => {
      const under = getBackgroundLocation(location);
      const alone = !under && location.pathname.startsWith("/image/");
      navigate(compareHref(ids), {
        state: {
          ...(alone ? {} : withBackgroundLocation(under ?? location)),
          ...(steps && stepsState(steps)),
          compareOpened: true,
        } satisfies CompareState & Record<string, unknown>,
      });
    },
    [navigate, location],
  );
}
