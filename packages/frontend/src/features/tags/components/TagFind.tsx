import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/cn";

/** On each tag found: what the finder steps through, in the page's order. */
export const TAG_HIT = "data-tag-hit";
const CURRENT = "data-tag-current";

/** How far the tags not found fade. */
export const NOT_FOUND = "opacity-20";

/** On each tag: scrolled to, it stops clear of the field floating over the
 * list's foot and of what that floats above. */
export const FIND_ROOM = "scroll-mb-[calc(var(--run-bar,0px)+var(--keyboard,0px)+5.5rem)]";

/** How much of the page's foot an on-screen keyboard covers, as
 * `--keyboard`: the browser lays it over what is pinned there. */
function useKeyboardRoom(on: boolean) {
  useLayoutEffect(() => {
    const view = window.visualViewport;
    if (!on || !view) return;
    const page = document.documentElement.style;
    const read = () => {
      // Zoomed in, what is out of view is not a keyboard's doing.
      const covered = view.scale > 1.01 ? 0 : window.innerHeight - view.height - view.offsetTop;
      page.setProperty("--keyboard", `${Math.max(0, Math.round(covered))}px`);
    };
    read();
    view.addEventListener("resize", read);
    view.addEventListener("scroll", read);
    return () => {
      view.removeEventListener("resize", read);
      view.removeEventListener("scroll", read);
      page.removeProperty("--keyboard");
    };
  }, [on]);
}

/**
 * Find a tag among those drawn inside `root`: they fade by `typed` and mark
 * the found ones with `TAG_HIT`; this steps through those, outlining the one
 * it is at. Enter presses it (its link or `data-tag-act` button; focused when
 * it has neither).
 */
export function useTagFind(root: RefObject<HTMLElement | null>, { onAct }: { onAct?: () => void } = {}) {
  /** Null: closed. */
  const [typed, setTyped] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [count, setCount] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const hits = useCallback(() => [...(root.current?.querySelectorAll<HTMLElement>(`[${TAG_HIT}]`) ?? [])], [root]);
  const marked = useRef<HTMLElement | null>(null);
  const shown = useRef("");
  // After every draw: the tags found change with what is typed and with the
  // tags themselves.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const found = typed ? hits() : [];
    const now = found[Math.min(at, found.length - 1)] ?? null;
    if (marked.current !== now) {
      marked.current?.removeAttribute(CURRENT);
      now?.setAttribute(CURRENT, "");
      marked.current = now;
    }
    setCount(found.length);
    // Into view on a key, not on every draw.
    const key = `${typed}\n${at}`;
    if (shown.current !== key) {
      shown.current = key;
      now?.scrollIntoView?.({ block: "nearest" });
    }
  });
  // A tag can be redrawn without this being drawn (its own editor closing).
  const [, redraw] = useState(0);
  const finding = typed !== null;
  useEffect(() => {
    if (!finding || !root.current) return;
    const seen = new MutationObserver(() => redraw((n) => n + 1));
    seen.observe(root.current, { childList: true, subtree: true, attributes: true, attributeFilter: [TAG_HIT] });
    return () => seen.disconnect();
  }, [finding, root]);
  // Focused once drawn: opened along with the tab it is in, the field is
  // still hidden at the call.
  const [asked, setAsked] = useState({ times: 0, fresh: false });
  useLayoutEffect(() => {
    const el = field.current;
    if (!asked.times || !el) return;
    el.focus();
    el.setSelectionRange(asked.fresh ? el.value.length : 0, el.value.length);
  }, [asked]);
  /** Opens it, or goes back to it; `text` is what was typed for it already. */
  const open = useCallback((text = "") => {
    setTyped((t) => text || (t ?? ""));
    if (text) setAt(0);
    setAsked((a) => ({ times: a.times + 1, fresh: !!text }));
  }, []);
  const close = useCallback(() => {
    setTyped(null);
    setAt(0);
  }, []);
  const type = (v: string) => {
    setTyped(v);
    setAt(0);
  };
  const step = (by: number) => {
    if (count) setAt((Math.min(at, count - 1) + by + count) % count);
  };
  const act = () => {
    const el = marked.current;
    if (!el) return;
    const press = el.matches("a, button") ? el : el.querySelector<HTMLElement>("[data-tag-act]");
    onAct?.();
    if (press) press.click();
    else el.focus();
    close();
  };
  return { typed, at: Math.min(at, Math.max(0, count - 1)), count, field, open, close, type, step, act };
}

/** Floats over the foot of the tags while they scroll: drawn last in what
 * holds them. */
export function TagFindField({ find }: { find: ReturnType<typeof useTagFind> }) {
  useKeyboardRoom(find.typed !== null);
  if (find.typed === null) return null;
  const { typed, count, at } = find;
  return (
    <div className="pointer-events-none sticky bottom-[calc(var(--run-bar,0px)+var(--keyboard,0px)+1rem)] z-[6] mt-4 flex justify-center">
    <div role="search" aria-label="Find a tag" className="pointer-events-auto flex h-11 w-full max-w-xs items-center gap-2.5 rounded-full border border-white/15 bg-raised/85 pl-4 pr-1.5 shadow-float backdrop-blur-md transition-[border-color] focus-within:border-brand-400/70 motion-safe:animate-float-in">
      <Search size={16} className={cn("shrink-0 transition-colors", typed.trim() && !count ? "text-faint" : "text-brand-300")} />
      <input
        ref={find.field}
        value={typed}
        aria-label="Find a tag"
        placeholder="Find a tag"
        enterKeyHint="go"
        onChange={(e) => find.type(e.target.value)}
        onBlur={() => {
          if (!typed.trim()) find.close();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          // Ctrl+Enter is the page's (Queue).
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") find.step(e.key === "ArrowDown" ? 1 : -1);
          else if (e.key === "Enter") find.act();
          else if (e.key === "Escape") {
            e.stopPropagation();
            find.close();
          } else return;
          e.preventDefault();
        }}
        className={cn(FIND_ROOM, "min-w-0 flex-1 border-0 bg-transparent p-0 text-sm text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none")}
      />
      <span role="status" className="shrink-0 text-xs tabular-nums text-muted">
        {typed.trim() && (count ? `${at + 1} of ${count}` : "No match")}
      </span>
      <button type="button" aria-label="Close find" onClick={find.close} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-white/10 hover:text-neutral-100">
        <X size={15} />
      </button>
    </div>
    </div>
  );
}
