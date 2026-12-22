import { useLocation } from "react-router-dom";
import { useNavigateNow } from "@/hooks/useNavigateNow";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { contextState } from "@/lib/viewContext";
import { imageHref, type Filters } from "@/features/images/lib/imageFilter";

/** Opens an image in the viewer over the current page, paging through the
 * images `filters` match; `context` names them in the view's corner. */
export function useOpenImage(filters: Filters, context?: string) {
  const navigate = useNavigateNow();
  const location = useLocation();
  return (id: string) =>
    navigate(imageHref(id, filters), {
      state: { ...withBackgroundLocation(location), ...contextState(context) },
    });
}
