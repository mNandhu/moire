import { useLocation, useNavigate } from "react-router-dom";
import { imageHref } from "@/features/images/lib/imageFilter";
import { useOverlayOpen, withBackgroundLocation } from "@/lib/backgroundLocation";
import { useCompareLatest } from "../hooks/useCompareLatest";
import { usePinDocked } from "../hooks/usePinDocked";
import { FloatingPin } from "./FloatingPin";

/** The pinned image over the page, unless it sits in the page. An image open
 * over the page has it too, by itself. `left`: the sidebar's width. */
export function PagePin({ left }: { left: number }) {
  const location = useLocation();
  const navigate = useNavigate();
  const covered = useOverlayOpen();
  const { has, docked, setDocked } = usePinDocked();
  const compareLatest = useCompareLatest("generate");
  if (covered || docked) return null;
  return (
    // Over the sidebar, under the phone's drawer.
    <FloatingPin left={left} className="z-[25]" name="Open the pinned image"
      onPress={(id) => navigate(imageHref(id), { state: withBackgroundLocation(location) })}
      compare={compareLatest && { name: "Compare with the latest image", run: compareLatest }}
      onDock={has ? () => setDocked(true) : undefined} />
  );
}
