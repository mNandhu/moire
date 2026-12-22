import { forwardRef, type MouseEvent } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { useNavigateNow } from "@/hooks/useNavigateNow";

/**
 * A click handler for a link into the image view that has the view drawn
 * within the click, so a key pressed right after goes to it and not to what
 * was on screen before (see useNavigateNow). A click the browser handles
 * (a new tab) is left to it.
 */
export function useOpenAtOnce() {
  const navigate = useNavigateNow();
  return ({ to, state, replace }: Pick<LinkProps, "to" | "state" | "replace">) =>
    (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(to, { state, replace });
    };
}

/** A link that opens an image, or steps to one: see {@link useOpenAtOnce}. */
export const ImageLink = forwardRef<HTMLAnchorElement, LinkProps>(function ImageLink(props, ref) {
  const openAtOnce = useOpenAtOnce();
  return <Link {...props} ref={ref} onClick={openAtOnce(props)} />;
});
