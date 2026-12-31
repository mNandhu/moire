import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueries } from "@tanstack/react-query";
import { ArrowLeft, Columns2, FlipHorizontal2, Maximize2, PanelBottom, PanelRight, Plus, SquareSplitHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Tooltip } from "@/components/ui/Tooltip";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { getBackgroundLocation } from "@/lib/backgroundLocation";
import { cn } from "@/lib/cn";
import { loadImage } from "@/lib/media";
import { PHONE } from "@/lib/screen";
import { COMPARE, isPrevImage } from "@/lib/shortcuts";
import { useSteps } from "@/lib/stepList";
import { CompareStage, type CompareMode } from "@/features/compare/components/CompareStage";
import { CompareWith } from "@/features/compare/components/CompareWith";
import { Letter } from "@/features/compare/components/Letter";
import { PinButton } from "@/features/compare/components/PinButton";
import { RecipeDiff } from "@/features/compare/components/RecipeDiff";
import { useToGallery, type CompareState } from "@/features/compare/hooks/useOpenCompare";
import { MAX_COMPARED, compareHref, comparedIds, letterOf } from "@/features/compare/lib/compareUrl";
import { sharedRatio } from "@/features/compare/lib/layout";
import { usePinned } from "@/features/compare/lib/pin";
import { useRecipes } from "@/features/compare/lib/recipes";
import { IconButton, Segments } from "@/features/generate/components/Segments";
import { useSharedZoom, Zoom } from "@/features/generate/components/ZoomImage";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { imageDocKey } from "@/features/images/lib/feedCache";
import { fetchImage } from "@/features/images/lib/imageApi";
import { imageHref } from "@/features/images/lib/imageFilter";
import { imageName } from "@/features/images/lib/triageUndo";

const MODES: readonly CompareMode[] = ["side", "slide", "flip"];
const PARSE_MODE = { parse: (raw: string) => MODES.find((m) => m === raw) };
const ROW_BUTTON = "grid h-7 w-7 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-line/60 hover:text-neutral-100 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10";

/** Two or more images held against each other: the images themselves, and
 * where the way they were made differs. The first is what the others are
 * held against. */
export default function ComparePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const ids = useMemo(() => comparedIds(location.search), [location.search]);
  const phone = useMediaQuery(PHONE);
  const [mode, setMode] = useLocalPref<CompareMode>("moire.compare.mode", "side", PARSE_MODE);
  const [panel, setPanel] = useLocalPref("moire.compare.panel", true);
  const [picked, setPicked] = useState(1);
  const [flipped, setFlipped] = useState(false);
  const [adding, setAdding] = useState(false);
  const adder = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [, setPin] = usePinned();
  const toGallery = useToGallery();
  const against = Math.min(picked, ids.length - 1);
  // Side by side the last one is walked; on top of each other, the one held against.
  const stepping = mode === "side" ? ids.length - 1 : against;
  const shared = useSharedZoom(`${mode} ${ids.length}`, root);
  useDocumentTitle("Compare");

  const opened = (location.state as CompareState | null)?.compareOpened;
  const close = () => {
    if (opened) navigate(-1);
    else navigate("/");
  };
  const show = (next: readonly string[]) => navigate(compareHref(next), { replace: true, state: location.state });

  const { data: recipes, isPlaceholderData, isError, refetch } = useRecipes(ids);
  const docs = useQueries({
    queries: ids.map((id) => ({
      queryKey: imageDocKey(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchImage(id, { signal }),
      staleTime: 30_000,
      retry: false,
    })),
  }).map((q) => q.data);

  // The list it was opened from, less the other images here.
  const list = useSteps(location);
  const walk = useMemo(() => {
    const at = ids[stepping];
    const items = list?.filter((x) => x._id === at || !ids.includes(x._id)) ?? [];
    const i = items.findIndex((x) => x._id === at);
    return { previous: items[i - 1]?._id, next: i < 0 ? undefined : items[i + 1]?._id };
  }, [list, ids, stepping]);
  useEffect(() => {
    for (const id of [walk.next, walk.previous]) if (id) void loadImage(id, { priority: "low" }).catch(() => {});
  }, [walk]);
  const goTo = (id: string) => {
    setFlipped(false);
    show(ids.map((x, i) => (i === stepping ? id : x)));
  };
  const step = walk.previous || walk.next
    ? { previous: walk.previous ? () => goTo(walk.previous!) : undefined, next: walk.next ? () => goTo(walk.next!) : undefined }
    : undefined;

  const flip = () => {
    if (mode !== "flip") setMode("flip");
    else setFlipped((f) => !f);
  };
  useHotkeys(
    [
      {
        ...COMPARE.step,
        run: (e) => {
          e.preventDefault();
          (isPrevImage(e.key) ? step?.previous : step?.next)?.();
        },
      },
      {
        ...COMPARE.flip,
        run: (e) => {
          // A focused control is pressed by it instead.
          if ((e.target as HTMLElement).closest?.("button, a, [role=slider]")) return;
          e.preventDefault();
          if (!e.repeat) flip();
        },
      },
      { ...COMPARE.back, run: (e) => { e.preventDefault(); if (!e.repeat) close(); } },
    ],
    { overlay: "ignore", skipHandled: true },
  );

  if (ids.length < 2) {
    return (
      <div className="fixed inset-0 grid place-items-center bg-canvas">
        <EmptyState icon={Columns2} title="Nothing to compare" actions={<Button onClick={close}><ArrowLeft size={16} /> Back</Button>} />
      </div>
    );
  }

  const open = (id: string) => {
    const under = getBackgroundLocation(location);
    navigate(imageHref(id), { state: under ? { backgroundLocation: under } : null });
  };
  const remove = (at: number) => {
    setPicked((p) => (p > at ? p - 1 : p));
    show(ids.filter((_, i) => i !== at));
  };

  return (
    <div ref={root} role="region" aria-label="Compare images" tabIndex={-1} className="fixed inset-0 flex flex-col overflow-hidden bg-canvas text-white outline-none"
      // A control pressed with the pointer gives the keys back: the next Space flips.
      onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault(); }}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:gap-3 sm:px-3">
        <button type="button" aria-label="Back" onClick={close} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-white"><ArrowLeft size={19} /></button>
        <h1 className="text-[15px] font-semibold max-sm:sr-only">Compare</h1>
        <Segments label="View" value={mode} pick={setMode} options={[
          { value: "side", name: "Side by side", icon: Columns2 },
          { value: "slide", name: "Slider", icon: SquareSplitHorizontal },
          { value: "flip", name: "Flip (Space)", icon: FlipHorizontal2 },
        ]} />
        {mode === "flip" && (
          <Segments label="Showing" value={letterOf(flipped ? 0 : against)} pick={(v) => {
            const i = v.charCodeAt(0) - 65;
            setFlipped(i === 0);
            if (i) setPicked(i);
          }} options={ids.map((_, i) => ({ value: letterOf(i), text: letterOf(i), name: `Show ${letterOf(i)}` }))} />
        )}
        {mode === "slide" && ids.length > 2 && (
          <Segments label="Against" value={letterOf(against)} lead={<span className="flex items-center px-2.5 text-muted">A and</span>}
            pick={(v) => setPicked(v.charCodeAt(0) - 65)}
            options={ids.slice(1).map((_, i) => ({ value: letterOf(i + 1), text: letterOf(i + 1), name: `Slide between A and ${letterOf(i + 1)}` }))} />
        )}
        <div className="ml-auto flex items-center gap-2">
          {!phone && <Zoom zoom={shared.zoom} set={shared.setZoom} />}
          <IconButton name={panel ? "Hide differences" : "Show differences"} icon={phone ? PanelBottom : PanelRight} onClick={() => setPanel(!panel)} />
        </div>
      </header>
      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <main className="flex min-h-0 min-w-0 flex-1 p-2 sm:p-3">
          <CompareStage ids={ids} mode={mode} against={against} flipped={flipped} flip={flip} ratio={sharedRatio(docs)} shared={shared} step={step} stepping={stepping} />
        </main>
        {panel && (
          <aside aria-label="Differences" className="flex shrink-0 flex-col overflow-y-auto border-line bg-surface max-md:h-[40dvh] max-md:border-t md:w-[360px] md:border-l lg:w-[400px]">
            <ul aria-label="Images" className="border-b border-line px-2 py-2">
              {ids.map((id, i) => (
                <li key={id} className="flex items-center gap-1 rounded-lg py-0.5 pl-2 text-sm">
                  <span className="relative mr-2 h-11 w-9 shrink-0 overflow-hidden rounded-md bg-canvas">
                    <LibraryImage key={id} id={id} size="small" className="object-cover" />
                    <Letter at={i} className="absolute left-0 top-0 rounded-none rounded-br" />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-neutral-200">{imageName(id)}</span>
                  <PinButton image={{ id, width: docs[i]?.width, height: docs[i]?.height }} className={ROW_BUTTON} size={14} />
                  <Tooltip bubble content="Open">
                    <button type="button" aria-label={`Open ${imageName(id)}`} className={ROW_BUTTON} onClick={() => open(id)}><Maximize2 size={14} /></button>
                  </Tooltip>
                  {ids.length > 2 && (
                    <Tooltip bubble content="Take out">
                      <button type="button" aria-label={`Take out ${imageName(id)}`} className={ROW_BUTTON} onClick={() => remove(i)}><X size={14} /></button>
                    </Tooltip>
                  )}
                </li>
              ))}
              {ids.length < MAX_COMPARED && (
                <li>
                  <button ref={adder} type="button" aria-haspopup="dialog" aria-expanded={adding} onClick={() => setAdding(!adding)}
                    className="mt-0.5 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-muted transition-colors hover:bg-raised hover:text-neutral-100 [@media(pointer:coarse)]:h-10">
                    <Plus size={15} className="mx-px" /> Add an image
                  </button>
                  <CompareWith anchor={adder} open={adding} onClose={() => setAdding(false)} imageId={ids[ids.length - 1]} taken={ids} list={list}
                    onPick={(id) => show([...ids, id])}
                    onGallery={() => {
                      setPin({ id: ids[0], width: docs[0]?.width, height: docs[0]?.height });
                      toGallery();
                    }} />
                </li>
              )}
            </ul>
            <div className={cn("transition-opacity", isPlaceholderData && "opacity-50")}>
              {recipes ? <RecipeDiff recipes={recipes} /> : isError ? (
                <div role="alert" className="flex items-center justify-between gap-3 px-4 py-4 text-sm text-muted">
                  Couldn't load the differences
                  <Button size="sm" variant="secondary" onClick={() => void refetch()}>Try again</Button>
                </div>
              ) : <div aria-hidden className="space-y-3 px-4 py-4">{[60, 85, 45].map((w) => (
                <div key={w} className="h-4 rounded bg-white/5 motion-safe:animate-pulse" style={{ width: `${w}%` }} />
              ))}</div>}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
