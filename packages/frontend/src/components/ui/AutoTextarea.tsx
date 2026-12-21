import React, { useCallback, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/cn";

/** A text field that wraps and grows with its text, up to `maxRows` lines
 * (then it scrolls). Fill, label and key handling are the caller's, as for
 * an `<input>`. */
export const AutoTextarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { maxRows?: number }
>(function AutoTextarea({ maxRows = 5, className, value, style, ...rest }, ref) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const set = useCallback((el: HTMLTextAreaElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  }, [ref]);
  useLayoutEffect(() => {
    const el = own.current;
    if (!el) return;
    el.style.height = "auto";
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const pad = el.offsetHeight - el.clientHeight;
    const cap = line * maxRows + pad;
    el.style.height = `${Math.min(el.scrollHeight + pad, cap)}px`;
    el.style.overflowY = el.scrollHeight + pad > cap ? "auto" : "hidden";
  }, [value, maxRows]);
  return <textarea ref={set} rows={1} value={value} style={style} className={cn("resize-none", className)} {...rest} />;
});
