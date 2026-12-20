// PROTOTYPE: compares design variants on the real page (?variant=). Delete
// once a variant is picked.
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useSyncExternalStore } from "react";

export type Variant<T extends string> = { id: T; label: string };

// Read from the address itself, not the router, so a component under test
// without one still renders its first variant.
const CHANGED = "moire:variant";
const subscribe = (l: () => void) => {
  window.addEventListener("popstate", l);
  window.addEventListener(CHANGED, l);
  return () => {
    window.removeEventListener("popstate", l);
    window.removeEventListener(CHANGED, l);
  };
};
const readVariant = () => new URLSearchParams(window.location.search).get("variant");

/** The variant the URL picks (`?variant=`), else the first. */
export function useVariant<T extends string>(variants: readonly Variant<T>[]): T {
  const v = useSyncExternalStore(subscribe, readVariant, () => null);
  return variants.find((x) => x.id === v)?.id ?? variants[0].id;
}

/** The yellow switcher pinned under the top bar. */
export function VariantChip<T extends string>({ variants, what }: { variants: readonly Variant<T>[]; what: string }) {
  const current = useVariant(variants);
  const i = variants.findIndex((x) => x.id === current);
  const go = (d: number) => {
    const next = variants[(i + d + variants.length) % variants.length];
    const url = new URL(window.location.href);
    url.searchParams.set("variant", next.id);
    window.history.replaceState(window.history.state, "", url);
    window.dispatchEvent(new Event(CHANGED));
  };
  return createPortal(
    <div className="fixed left-1/2 top-16 z-[100] flex -translate-x-1/2 items-center gap-1 rounded-full bg-yellow-300 px-1.5 py-1 text-sm font-medium text-neutral-900 shadow-lg">
      <button type="button" aria-label="Previous variant" onClick={() => go(-1)} className="rounded-full p-1 hover:bg-yellow-200">
        <ChevronLeft size={16} />
      </button>
      <span className="px-1 tabular-nums">
        {what}: {String.fromCharCode(65 + i)}. {variants[i].label}
      </span>
      <button type="button" aria-label="Next variant" onClick={() => go(1)} className="rounded-full p-1 hover:bg-yellow-200">
        <ChevronRight size={16} />
      </button>
    </div>,
    document.body,
  );
}
