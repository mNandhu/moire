import { useCallback } from "react";
import type { StepList } from "@/lib/stepList";
import { usePinned, type Pinned } from "../lib/pin";
import { useOpenCompare } from "./useOpenCompare";

/** The P and C keys of a tile: keep its image on screen (or let it go), and
 * hold it against the pinned one. With none pinned C pins it, so that C on
 * one image and then on another compares the two. */
export function useComparePinned() {
  const [pin, setPin] = usePinned();
  const open = useOpenCompare();
  const toggle = useCallback((image: Pinned) => setPin((now) => (now?.id === image.id ? null : image)), [setPin]);
  const compare = useCallback(
    (image: Pinned, steps?: StepList) => {
      if (!pin) setPin(image);
      else if (pin.id !== image.id) open([pin.id, image.id], steps);
    },
    [pin, setPin, open],
  );
  return { pin, toggle, compare };
}
