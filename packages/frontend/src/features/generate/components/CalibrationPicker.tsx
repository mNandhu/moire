import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EyeOff, LayoutGrid, Square, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useQuietNotices } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { fitTiles, hiddenTiles, runLine, secondsText, SETTING, settingWord, valueText, viewable, type Run, type RunActions, type RunStep, type Section, type Setting, type Tile } from "../lib/runs";
import { PickCaption, StepImage } from "./RunTiles";
import { IconButton, PHONE, Segments, TOUCH } from "./Segments";
import { Full, TAP_SLOP, useSharedZoom, Zoom } from "./ZoomImage";

/** What shuffles the hidden values; empty, they show. New each time they are
 * hidden, so a letter seen with its value says nothing later. */
export const HIDE_KEY = "moire.generate.calibrationHidden";

export const pickText = (s: Setting) => `Choose ${s === "steps" ? "steps" : `a ${settingWord(s)}`}`;

const PLURAL: Record<Setting, string> = { cfg: "CFG values", steps: "steps", sampler: "samplers", checkpoint: "checkpoints" };

const GAP = 10;
/** The caption under an image. */
const UNDER = 34;
const SWIPE = 45;

type Made = Tile & { step: RunStep & { image_id: string } };

/** A calibration's images of one setting as large as the window lets them
 * be, all side by side or one at a time in the same place, at one zoom, to
 * pick one from; their values hidden and shuffled when asked. */
export function CalibrationPicker({ run, section, ratio, actions, chosen, choose, one, onClose }: {
  run: Run; section: Section; ratio: number; actions: RunActions;
  chosen?: number; choose: (n: number) => void;
  /** Opened at one image. */
  one: boolean;
  onClose: () => void;
}) {
  const phone = useMediaQuery(PHONE), touch = useMediaQuery(TOUCH);
  const [salt, setSalt] = useLocalPref(HIDE_KEY, "");
  const [view, setView] = useState<"all" | "one">(one || phone ? "one" : "all");
  const root = useRef<HTMLDivElement>(null);
  const { zoom, setZoom, place, sync } = useSharedZoom(view, root);
  const press = useRef<{ x: number; y: number; left: number; top: number; moved: boolean; touch: boolean } | null>(null);
  useQuietNotices();

  const hidden = !!salt;
  const tiles = hidden ? hiddenTiles(section.tiles, salt) : section.tiles;
  const made = tiles.filter((t): t is Made => viewable(t.step));
  const ask = run.pick && section.stages.includes(run.pick.stage) ? run.pick : null;
  // One at a time, the one shown is the one picked. The first shown stays,
  // whatever comes before it later; one that is gone leaves nothing picked.
  const [first, setFirst] = useState<number>();
  if (view === "one" && chosen == null && first == null && made.length) setFirst(made[0].step.n);
  const on = made.find(t => t.step.n === (chosen ?? (view === "one" ? first : undefined)));
  const n = on?.step.n;
  const ready = !!ask && !actions.busy && n != null && ask.steps.some(s => s.n === n);
  const nameOf = (t: Tile) => hidden ? `image ${t.caption}` : `${SETTING[section.setting]} ${t.caption}`;
  const go = (d: number) => {
    if (!made.length) return;
    const at = on ? made.indexOf(on) : d > 0 ? -1 : 0;
    choose(made[(at + d + made.length) % made.length].step.n);
  };

  const say = (then: "next" | "closer" | "finish") => () => {
    if (!ready) return;
    void actions.pick(ask.stage, n, then);
    // A closer look adds to these: they stay to compare it with.
    if (then !== "closer") onClose();
  };
  const near = ask && n != null ? ask.closer[String(n)] ?? [] : [];
  const button = (text: string, then: "next" | "closer" | "finish", primary: boolean) => (
    <Tooltip key={then} bubble content={ask && n == null ? "Pick one first" : undefined}>
      <Button size="sm" variant={primary ? "primary" : "secondary"} aria-disabled={!ready || undefined}
        className={cn("h-auto min-h-8 whitespace-normal py-1", touch && "min-h-11", !ready && "opacity-50")} onClick={say(then)}>{text}</Button>
    </Tooltip>
  );

  const [space, setSpace] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!space) return;
    const read = () => setRoom({ width: space.clientWidth - 16, height: space.clientHeight - 16 });
    read();
    const seen = new ResizeObserver(read);
    seen.observe(space);
    return () => seen.disconnect();
  }, [space]);
  const fit = phone
    ? { columns: ratio > 1.1 ? 1 : 2, size: undefined }
    : fitTiles(tiles.length, ratio, room.width, room.height, { gap: GAP, under: UNDER, least: 200 });

  /** A box of the shared zoom: dragged with the mouse, scrolled under a
   * finger, tapped, and swiped when nothing in it scrolls. */
  const box = (i: number, className: string, tap: (() => void) | undefined, children: ReactNode, style?: React.CSSProperties) => (
    <div ref={place(i)} onScroll={() => sync(i)} style={style}
      className={cn("relative touch-pan-y overflow-auto rounded-lg bg-black/30 [scrollbar-width:none]", zoom > 1 && "touch-pan-x cursor-grab active:cursor-grabbing", className)}
      onPointerDown={e => {
        const el = e.currentTarget;
        // A second finger: a pinch, no swipe.
        if (!e.isPrimary) { press.current = null; return; }
        press.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false, touch: e.pointerType !== "mouse" };
        if (e.pointerType === "mouse" && e.button === 0 && zoom > 1) el.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const p = press.current;
        if (!p) return;
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > TAP_SLOP) p.moved = true;
        if (p.touch || !(e.buttons & 1) || zoom === 1) return;
        e.currentTarget.scrollLeft = p.left - (e.clientX - p.x);
        e.currentTarget.scrollTop = p.top - (e.clientY - p.y);
      }}
      onPointerUp={e => {
        const p = press.current;
        if (!p?.touch || zoom > 1 || view !== "one") return;
        const dx = e.clientX - p.x;
        if (Math.abs(dx) > SWIPE && Math.abs(dx) > 1.5 * Math.abs(e.clientY - p.y)) go(dx < 0 ? 1 : -1);
      }}
      onClick={() => { if (!press.current?.moved) tap?.(); }}>
      <div className="relative" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>{children}</div>
    </div>
  );
  /** `step` without what its error names. */
  const plain = (step: RunStep | undefined) => hidden && step?.error ? { ...step, error: "It failed" } : step;
  const image = (t: Made, shown = true) => (
    <Full key={t.step.image_id} id={t.step.image_id} known={t.step.thumb_url ?? undefined} hidden={!shown} />
  );
  const words = (t: Tile) => <>{t.caption}{t.now && <span className="ml-1.5 text-faint">current</span>}</>;
  /** How long it took: told by the hidden steps' own, so hidden with them. */
  const took = (t: Made) => {
    const text = hidden ? null : secondsText(t.step);
    return text && t.step.loading ? <Tooltip bubble content="With the checkpoint's loading"><span>{text}</span></Tooltip> : text;
  };
  const tabbable = (t: Made) => t === (on ?? made[0]);

  const keys = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || (e.target as HTMLElement).matches("input") || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    go(e.key === "ArrowLeft" ? -1 : 1);
  };
  const line = ask ? null : runLine(hidden ? { ...run, detail: "" } : run);
  const useText = !on ? ask?.next ? `Next: ${PLURAL[ask.next]}` : run.state === "ended" ? "Save" : "Finish"
    : run.state === "ended" ? `Save ${on.caption}` : `Use ${on.caption}${ask?.next ? `, then try ${PLURAL[ask.next]}` : " and finish"}`;
  return (
    <Dialog open onClose={onClose} ariaLabel={pickText(section.setting)} initialFocusRef={root}
      className={cn("flex flex-col overflow-hidden p-0 [&>div:first-child]:flex [&>div:first-child]:min-h-0 [&>div:first-child]:flex-1 [&>div:first-child]:flex-col",
        phone ? "-m-4 h-[100dvh] max-h-none w-screen max-w-none rounded-none border-0" : "h-[96dvh] max-w-[98vw]")}>
      <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" onKeyDown={keys}>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line/60 px-2">
          {!phone && <h2 className="px-1 text-sm font-medium text-neutral-100">{pickText(section.setting)}</h2>}
          <Segments label="View" value={view} pick={setView}
            options={[{ value: "all", name: "Side by side", icon: LayoutGrid }, { value: "one", name: "One at a time", icon: Square }]} />
          <Segments label="Values" value={hidden ? "hide" : undefined} pick={() => setSalt(hidden ? "" : Math.random().toString(36).slice(2))}
            options={[{ value: "hide", name: "Hide values", icon: EyeOff, text: phone ? undefined : "Hide values" }]} />
          <div className="ml-auto flex items-center gap-2">
            <Zoom zoom={zoom} set={setZoom} />
            <IconButton name="Close" icon={X} onClick={onClose} />
          </div>
        </div>
        {view === "all" ? (
          <div ref={setSpace} className="grid min-h-0 flex-1 overflow-y-auto p-2">
            <div role="radiogroup" aria-label={pickText(section.setting)} className="m-auto grid w-full justify-center"
              style={{ gap: GAP, gridTemplateColumns: `repeat(${fit.columns}, ${fit.size ? `${fit.size}px` : "minmax(0, 1fr)"})` }}>
              {tiles.map((t, i) => {
                const mine = made.find(m => m.key === t.key);
                return (
                  <div key={t.key} className="min-w-0">
                    {mine ? <>
                      {box(i, cn("w-full", mine === on && "ring-2 ring-brand-400 ring-offset-2 ring-offset-neutral-900"), () => choose(mine.step.n), image(mine), { aspectRatio: ratio })}
                      <PickCaption on={mine === on} tabbable={tabbable(mine)} end={took(mine)} pick={() => choose(mine.step.n)}>{words(t)}</PickCaption>
                    </> : <>
                      <StepImage step={plain(t.step)} tile={t} ratio={ratio} name={nameOf(t)} />
                      <p className="mt-0.5 py-1 pl-[19px] text-xs leading-4 text-muted">{words(t)}</p>
                    </>}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
            {box(0, "min-h-0 flex-1", undefined, made.map(t => image(t, t === on)))}
            <div role="radiogroup" aria-label={pickText(section.setting)} className="flex shrink-0 gap-2 overflow-x-auto p-1 [justify-content:safe_center] [scrollbar-width:none]">
              {made.map(t => <Small key={t.key} tile={t} ratio={ratio} on={t === on} tabbable={tabbable(t)} pick={() => choose(t.step.n)} go={go} end={took(t)}>{words(t)}</Small>)}
            </div>
          </div>
        )}
        <div className={cn("flex shrink-0 flex-wrap items-center gap-2 border-t border-line/60 px-3 py-2.5", phone && "pb-[max(0.625rem,env(safe-area-inset-bottom))]")}>
          <p aria-live="polite" className="mr-auto min-w-0 text-xs text-muted">
            {actions.error ? <span role="alert" className="text-red-300">{actions.error}</span> : line?.text ?? (!ask && `${made.length} of ${tiles.length} made`)}
          </p>
          {ask && near.length > 0 && button(hidden ? `Also try ${near.length} close to ${on!.caption}` : `Also try ${near.map(valueText).join(" and ")}`, "closer", false)}
          {ask?.next && button("Finish", "finish", false)}
          {ask && button(useText, ask.next ? "next" : "finish", true)}
        </div>
      </div>
    </Dialog>
  );
}

/** One at a time: an image of the row under it, picked to be shown. */
function Small({ tile, ratio, on, tabbable, pick, go, end, children }: { tile: Made; ratio: number; on: boolean; tabbable: boolean; pick: () => void; go: (d: number) => void; end?: ReactNode; children: ReactNode }) {
  const el = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!on) return;
    el.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // The arrows moved on from another of the row: the focus goes along.
    if (document.activeElement?.matches("[data-small]")) el.current?.focus();
  }, [on]);
  return (
    <button ref={el} data-small type="button" role="radio" aria-checked={on} tabIndex={tabbable ? 0 : -1} onClick={pick}
      onKeyDown={e => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        go(e.key === "ArrowUp" ? -1 : 1);
      }}
      className={cn("flex min-w-11 max-w-28 shrink-0 flex-col items-center gap-1 rounded-md p-1 text-2xs leading-3 tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-brand-300", on ? "bg-brand-500/20 text-brand-100" : "text-muted hover:text-neutral-100")}>
      <span className="block h-14 overflow-hidden rounded" style={{ aspectRatio: ratio }}>
        {tile.step.thumb_url && <img src={tile.step.thumb_url} alt="" className="h-full w-full object-cover" draggable={false} />}
      </span>
      <span className="max-w-full truncate">{children}</span>
      {end && <span className="text-faint">{end}</span>}
    </button>
  );
}
