import { useCallback, useContext } from "react";
import { UNSAFE_DataRouterContext as DataRouterContext, useNavigate, type NavigateOptions, type To } from "react-router-dom";

/**
 * `useNavigate` that has the new page on screen when it returns.
 *
 * The router moves the address at once but redraws in a transition, a frame
 * or more later. A key pressed in between ran against the page as it was: in
 * the image view it stepped from, scored or quarantined the image being left.
 * Drawn within the navigation, there is no in between.
 *
 * Asked of the router itself: inside `<Routes>` (every page here)
 * `useNavigate` drops `flushSync`. Takes absolute addresses only. React can't
 * draw at once from inside an effect, so call it there in a microtask.
 */
export function useNavigateNow(): (to: To, opts?: NavigateOptions) => void {
  const router = useContext(DataRouterContext)?.router;
  const navigate = useNavigate();
  return useCallback(
    (to, opts) => {
      if (router) void router.navigate(to, { ...opts, flushSync: true });
      else void navigate(to, opts);
    },
    [router, navigate],
  );
}
