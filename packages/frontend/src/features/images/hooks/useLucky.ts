import { useCallback, useState } from "react";
import { useLocation } from "react-router-dom";
import { useNavigateNow } from "@/hooks/useNavigateNow";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { stepsState } from "@/lib/stepList";
import { contextState, withoutContext } from "@/lib/viewContext";
import { hasActiveFilter, imageHref, type Filters } from "@/features/images/lib/imageFilter";
import {
  IMAGE_FEED_PREFIX,
  IMAGE_GROUPS_PREFIX,
  fetchRandomImages,
  reshuffleImages,
} from "@/features/images/lib/imageApi";

/** The step list a lucky pick opens with: its run of random images. */
const LUCKY_STEPS = "lucky";

/**
 * "I'm feeling lucky": open a random image the gallery filter matches. The
 * view steps through a run of random picks (a step list of its own), not the
 * feed: a random image sits anywhere in it, and finding it there would page
 * through the feed up to it. `context` names the filter in the view.
 *
 * `inView`: called from the image view itself, which may have been opened
 * from anywhere (the gallery, Discover, a character, a deep link). The pick
 * then replaces the open image in place, as the arrows do, keeping the page
 * the view was opened over so Back still leaves in one step; the step list
 * becomes the new random run. The context stays only while a filter backs it
 * (a shelf or a character opens with its filter in the URL); one naming just
 * the opener's own list (an Overview session) no longer fits a random pick.
 * `current`, the open image, is never the pick, or R would seem to do nothing.
 */
export function useLucky(
  filters: Filters,
  context?: string,
  { inView = false, current }: { inView?: boolean; current?: string } = {},
) {
  const navigate = useNavigateNow();
  const location = useLocation();
  const { push } = useToast();
  const [busy, setBusy] = useState(false);

  const feelLucky = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const items = await fetchRandomImages(filters);
      if (!items.length) {
        push("No images to pick from", "info");
        return;
      }
      const steps = stepsState({ name: LUCKY_STEPS, items });
      if (inView) {
        const pick = items.find((i) => i._id !== current);
        if (!pick) {
          push("No other image to pick", "info");
          return;
        }
        const opened = location.state && typeof location.state === "object" ? location.state : {};
        const kept = hasActiveFilter(filters) ? opened : withoutContext(opened);
        navigate(imageHref(pick._id, filters), { replace: true, state: { ...kept, ...steps } });
      } else {
        navigate(imageHref(items[0]._id, filters), {
          state: { ...withBackgroundLocation(location), ...steps, ...contextState(context) },
        });
      }
    } catch (e) {
      push(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }, [busy, filters, context, inView, current, location, navigate, push]);

  return { feelLucky, busy };
}

/** Re-roll the shuffled order, then show the gallery's feed from its start. */
export function useReshuffle() {
  const qc = useQueryClient();
  const { push } = useToast();
  const [busy, setBusy] = useState(false);

  const reshuffle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      await reshuffleImages();
      await Promise.all([
        qc.resetQueries({ queryKey: IMAGE_FEED_PREFIX }),
        qc.resetQueries({ queryKey: IMAGE_GROUPS_PREFIX }),
      ]);
    } catch (e) {
      push(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }, [busy, push, qc]);

  return { reshuffle, busy };
}
