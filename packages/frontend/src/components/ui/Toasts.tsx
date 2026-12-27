import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

type ToastType = "info" | "success" | "error";

type Toast = {
  id: number;
  key?: string;
  message: string;
  type?: ToastType;
  action?: { label: string; onClick: () => void };
  title?: string;
  icon?: React.ReactNode;
  compact?: boolean;
};

export type ToastOptions = {
  type?: ToastType;
  /**
   * An inline button on the toast: the undo affordance for reversible bulk
   * actions. Clicking it dismisses the toast.
   */
  action?: { label: string; onClick: () => void };
  /** Override the auto-dismiss delay. Actionable toasts default to longer. */
  durationMs?: number;
  /** A notification rather than a passing note: drawn as a card, `title`
   * over the message, with `icon` and a close button. It stays longer, and
   * while pointed at. */
  title?: string;
  icon?: React.ReactNode;
  /** A notification on one low row, for a narrow screen it would cover. */
  compact?: boolean;
  /** What it is about: a later one with the same key takes its place, and
   * `useClearNotice` takes it away. */
  key?: string;
};

type ToastCtx = {
  push: (message: string, typeOrOpts?: ToastType | ToastOptions) => void;
  /** Hide routine notifications until the returned function is called. */
  quiet: () => () => void;
  /** Take away what was pushed with this key. */
  clear: (key: string) => void;
};

const Ctx = createContext<ToastCtx | null>(null);

const PLAIN_MS = 2500;
/** Actionable toasts stay longer: an undo you can't reach isn't an undo. */
const ACTION_MS = 7000;
const NOTICE_MS = 8000;
/** A notification pointed at and left again gets this long once more. */
const NOTICE_AFTER_HOVER_MS = 3000;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) {
      clearTimeout(t);
      timers.current.delete(id);
    }
    setToasts((list) => list.filter((x) => x.id !== id));
  }, []);

  const push = useCallback(
    (message: string, typeOrOpts: ToastType | ToastOptions = "info") => {
      // Accepts the old `push(msg, "success")` shape as well as an options
      // object, so existing call sites keep working unchanged.
      const opts: ToastOptions =
        typeof typeOrOpts === "string" ? { type: typeOrOpts } : typeOrOpts;
      const id = Date.now() + Math.floor(Math.random() * 1000);
      const ms =
        opts.durationMs ??
        (opts.title ? NOTICE_MS : opts.action ? ACTION_MS : PLAIN_MS);
      const toast: Toast = {
        id,
        key: opts.key,
        message,
        type: opts.type ?? "info",
        action: opts.action,
        title: opts.title,
        icon: opts.icon,
        compact: opts.compact,
      };
      setToasts((list) => [
        ...list.filter((x) => !opts.key || x.key !== opts.key),
        toast,
      ]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), ms),
      );
    },
    [dismiss],
  );

  /** Hold a toast while pointed at; give it a little longer once left. */
  const hold = useCallback((id: number) => {
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
  }, []);
  const release = useCallback(
    (id: number) => {
      hold(id);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), NOTICE_AFTER_HOVER_MS),
      );
    },
    [hold, dismiss],
  );

  const [quieted, setQuieted] = useState(0);
  const quiet = useCallback(() => {
    setQuieted((n) => n + 1);
    return () => setQuieted((n) => n - 1);
  }, []);

  const clear = useCallback(
    (key: string) => setToasts((list) => list.filter((x) => x.key !== key)),
    [],
  );

  const value = useMemo(() => ({ push, quiet, clear }), [push, quiet, clear]);

  return (
    <Ctx.Provider value={value}>
      {children}
      <NoticeStack>
        {toasts.map(
          (t) =>
            t.title && (!quieted || t.type === "error") && (
              <NoticeCard
                key={t.id}
                toast={t}
                onDismiss={() => dismiss(t.id)}
                onHold={() => hold(t.id)}
                onRelease={() => release(t.id)}
              />
            ),
        )}
      </NoticeStack>
      {/* Sits above the selection bar rather than under it. */}
      <div className="fixed bottom-4 right-4 z-[1000] space-y-2">
        {toasts.map((t) =>
          t.title ? null : (
            <div
              key={t.id}
              role={t.type === "error" ? "alert" : "status"}
              className={cn(
                "min-w-[240px] max-w-[380px] px-3 py-2 rounded-xl shadow-lg border backdrop-blur",
                "flex items-center gap-3 motion-safe:animate-fade-in",
                t.type === "success"
                  ? "bg-emerald-900/70 border-emerald-700 text-emerald-100"
                  : t.type === "error"
                    ? "bg-red-900/70 border-red-700 text-red-100"
                    : "bg-neutral-900/85 border-neutral-700 text-neutral-100",
              )}
            >
              <span className="flex-1 text-sm">{t.message}</span>
              {t.action && (
                <button
                  onClick={() => {
                    t.action?.onClick();
                    dismiss(t.id);
                  }}
                  className="shrink-0 px-2 py-1 rounded-lg text-xs font-semibold uppercase tracking-wide bg-white/10 hover:bg-white/20 transition-colors"
                >
                  {t.action.label}
                </button>
              )}
            </div>
          ),
        )}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

/** While mounted, keeps routine notifications (work that finished) off the
 * screen: for a view they would cover. Errors still show, and one hidden
 * comes back if its time isn't up. */
export function useQuietNotices() {
  const quiet = useContext(Ctx)?.quiet;
  useEffect(() => quiet?.(), [quiet]);
}

/** Takes a notification away by its key, once what it says is on the screen. */
export function useClearNotice() {
  return useContext(Ctx)?.clear;
}

/** How far below the top notifications start: under the page's pinned band
 * (`data-top-band`: a sticky page header, the gallery's search band), but
 * no lower than this, so an open filter panel doesn't push them away. */
const NOTICE_TOP_MAX = 160;
const NOTICE_GAP = 8;

function bandBottom(): number {
  let bottom = 0;
  for (const el of document.querySelectorAll("[data-top-band]")) {
    bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
  }
  return Math.min(bottom, NOTICE_TOP_MAX) + NOTICE_GAP;
}

/** The notifications' column, kept under the page's pinned band while any
 * shows: the band can wrap to a second row or fold out filters. */
function NoticeStack({ children }: { children: React.ReactNode }) {
  const shown = React.Children.toArray(children).some(Boolean);
  const [top, setTop] = useState(NOTICE_GAP);
  useLayoutEffect(() => {
    if (!shown) return;
    const update = () => setTop(bandBottom());
    update();
    const ro = new ResizeObserver(update);
    for (const el of document.querySelectorAll("[data-top-band]"))
      ro.observe(el);
    window.addEventListener("resize", update);
    // A page change swaps the band: check again now and then while shown.
    const every = setInterval(update, 500);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      clearInterval(every);
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div
      className="pointer-events-none fixed right-3 z-[1000] flex flex-col items-end gap-2"
      style={{ top }}
    >
      {children}
    </div>
  );
}

/** A toast with a title: a notification, one thin row. Clicking it does its
 * action (and closes it); the cross only closes it. */
function NoticeCard({
  toast: t,
  onDismiss,
  onHold,
  onRelease,
}: {
  toast: Toast;
  onDismiss: () => void;
  onHold: () => void;
  onRelease: () => void;
}) {
  const tone =
    t.type === "error"
      ? "text-red-300"
      : t.type === "success"
        ? "text-emerald-300"
        : "text-brand-200";
  const body = (
    <>
      {t.icon && <span className={cn("shrink-0", tone)}>{t.icon}</span>}
      <span className={cn("min-w-0 flex-1", t.compact && "truncate")}>
        {/* Two lines at most; pointed at, all of it. */}
        <span
          className={
            t.compact
              ? "text-xs font-medium text-neutral-100"
              : "block truncate text-sm font-medium text-neutral-100 group-hover:whitespace-normal"
          }
        >
          {t.title}
        </span>
        <span
          className={
            t.compact
              ? "ml-2 text-xs text-neutral-400"
              : "line-clamp-2 text-xs text-neutral-400 break-words group-hover:line-clamp-none"
          }
        >
          {t.message}
        </span>
      </span>
    </>
  );
  return (
    <div
      role="status"
      aria-label={t.title}
      onMouseEnter={onHold}
      onMouseLeave={onRelease}
      onFocus={onHold}
      onBlur={onRelease}
      className={cn(
        "pointer-events-auto group flex items-center rounded-lg border border-line-strong",
        t.compact ? "max-w-[calc(100vw-1.5rem)]" : "w-[min(340px,calc(100vw-1.5rem))]",
        "bg-surface/95 shadow-lg shadow-black/40 backdrop-blur motion-safe:animate-fade-in",
      )}
    >
      {t.action ? (
        <button
          type="button"
          onClick={() => {
            t.action?.onClick();
            onDismiss();
          }}
          className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-l-lg pl-3 pr-1 text-left transition-colors hover:bg-white/[0.04]", t.compact ? "h-9" : "py-2")}
        >
          {body}
        </button>
      ) : (
        <div className={cn("flex min-w-0 flex-1 items-center gap-2.5 pl-3 pr-1", t.compact ? "h-9" : "py-2")}>
          {body}
        </div>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="mr-1.5 grid h-6 w-6 shrink-0 place-items-center rounded-md text-neutral-500 transition-colors hover:bg-white/5 hover:text-neutral-200"
      >
        <X size={14} />
      </button>
    </div>
  );
}
