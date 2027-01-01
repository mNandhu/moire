import { useCopy } from "@/hooks/useCopy";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  Suspense,
  useLayoutEffect,
} from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { errorText } from "@/lib/api";
import { isHiddenBySensitivity } from "@/features/tags/lib/sensitivityQueries";
import { ArrowLeft, ChevronLeft, ChevronRight, Ban, Columns2, Download, EyeOff, FolderOpen, GalleryHorizontal, PanelBottom, PanelRight } from "lucide-react";
import { imageFileUrl } from "@/lib/media";
import { useToast } from "@/components/ui/Toasts";
import { ImageCharacters } from "@/features/images/components/viewer/ImageCharacters";
import { parseFilters, type ImageDetail, type ImageFields } from "@/features/images/lib/imageFilter";
import { useBatchRows, useFoldedBatches } from "@/features/images/hooks/useBatchRows";
import { useBatchPlacement } from "@/features/images/hooks/useBatchPlacement";
import { fetchImage, markImageViewed } from "@/features/images/lib/imageApi";
import { IMAGE_DOC_STALE_MS, useImageStepper } from "@/features/images/hooks/useImageStepper";
import { useLucky } from "@/features/images/hooks/useLucky";
import { fetchWorkflow, workflowClipboardText } from "@/features/metadata/lib/rules";
import { accentFromBlurhash } from "@/lib/blurhash";
import { pickRating } from "@/lib/rating";
import { tagFlow, toPromptText } from "@/features/tags/lib/tags";
import { splitBoilerplate } from "@/features/tags/lib/boilerplate";
import { libraryPageHref, useLibraries } from "@/features/library/lib/libraries";
import { useBoilerplate } from "@/features/tags/lib/settingsQueries";
import { useHotkeys } from "@/hooks/useHotkeys";
import { SHEET_PEEK, useDetailsSheet } from "@/features/images/hooks/useDetailsSheet";
import { IMAGE, isPrevImage } from "@/lib/shortcuts";
import { useSwipe } from "@/hooks/useSwipe";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { SMALL } from "@/lib/screen";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useScoreOnImage } from "@/features/images/hooks/useScoreOnImage";
import { ScoreMark, ScorePicker } from "@/components/ui/ScoreMark";
import { GenPanel, PanelFit } from "@/features/images/components/viewer/GenPanel";
import { RatingEditor } from "@/features/images/components/viewer/RatingEditor";
import { DetailTabs } from "@/features/images/components/viewer/DetailTabs";
import { ReferenceButton } from "@/features/llm/components/ReferenceButton";
import { useInsightsTab } from "@/features/llm/lib/llmApi";
import { CharacterHoverProvider } from "@/features/images/components/viewer/CharacterHover";
import { TagsSection } from "@/features/images/components/viewer/TagsSection";
import { ImagePath } from "@/features/images/components/viewer/ImagePath";
import { FILMSTRIP_ROOM } from "@/features/images/components/viewer/FilmStrip";
import { FilmStripRows } from "@/features/images/components/viewer/FilmStripRows";
import { useLocalPref } from "@/hooks/useLocalPref";
import { preloadablePage } from "@/lib/lazyPage";

import { OVERLAY_BTN, ViewContext } from "@/features/images/components/viewer/ImageViewLoading";
import { cachedTile, imageDocKey, invalidateFeeds, syncFeedsFromDoc } from "@/features/images/lib/feedCache";
import { pressScore, toggleQuarantine, writeScore } from "@/features/images/lib/triageImage";
import { imageName } from "@/features/images/lib/triageUndo";
import { useTriageUndo } from "@/features/images/hooks/useTriageUndo";
import { Tooltip } from "@/components/ui/Tooltip";
import { QuarantineBar } from "@/features/images/components/viewer/QuarantineBar";

import { CompareWith } from "@/features/compare/components/CompareWith";
import { FloatingPin } from "@/features/compare/components/FloatingPin";
import { PinButton } from "@/features/compare/components/PinButton";
import { useComparePinned } from "@/features/compare/hooks/useComparePinned";
import { useOpenCompare, useToGallery } from "@/features/compare/hooks/useOpenCompare";
import { stepsAround } from "@/features/compare/lib/steps";
import { useSteps, type StepList } from "@/lib/stepList";

/** Read when the tab is first opened: most images are looked at without it. */
const { Page: FeedbackPanel } = preloadablePage<{ imageId: string; preview?: boolean }>(() => import("@/features/llm/components/FeedbackPanel").then(m => ({ default: m.FeedbackPanel })));

/** The stage's tools, by the panel's own: smaller than Back and the steps,
 * but not under a finger. */
const STAGE_BTN = `${OVERLAY_BTN} touch:p-[11px]`;

/** How long an image is on screen before it counts as opened. */
const VIEW_DWELL_MS = 1500;
/** How long a score set with the panel shut stays on the image, then fades. */
const MARK_HOLD_MS = 1200;
const MARK_FADE_MS = 300;

export default function ImageView() {
  // `routeId` is where the URL points; `id` is the image actually on screen
  // (see useImageStepper).
  const { id: routeId } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { push } = useToast();
  const copy = useCopy();
  const queryClient = useQueryClient();
  // On a phone the panel is a sheet over the image's lower part (see useDetailsSheet).
  const phone = useMediaQuery(SMALL);
  const PanelIcon = phone ? PanelBottom : PanelRight;
  const { infoOpen, setInfoOpen, open, sheet, setSheet, dragging, sheetDrag, stageSwipe, justDragged, sheetStyle, asideRef } = useDetailsSheet(phone);
  // The details panel's scroller and its content, for PromptBlock to fit the
  // prompt into the room left over (see PanelFit).
  const [panelScroller, setPanelScroller] = useState<HTMLDivElement | null>(null);
  const [panelContent, setPanelContent] = useState<HTMLDivElement | null>(null);
  const panelFit = useMemo(
    () => (panelScroller && panelContent ? { scroller: panelScroller, content: panelContent } : null),
    [panelScroller, panelContent],
  );
  // Which image has actually painted. Tracked by id rather than as a boolean
  // so it resets with every navigation (a write-once flag would let one failed
  // load disable the glow for the rest of the session) and so a fresh mount,
  // where there is no previous frame to hold, still reads as loading.
  const [loadedId, setLoadedId] = useState<string | null>(null);

  // Image filter carried in the URL, drives the shared Image feed so the
  // pages the gallery already fetched are reused here (no separate paging code).
  const filters = useMemo(() => parseFilters(searchParams), [searchParams]);
  // Batches the view has read show as one tile in the feed (see useBatchRows).
  const [batchPlacement] = useBatchPlacement();
  const folded = useFoldedBatches(routeId, batchPlacement);
  const { id, shown, pending, index, list, fileUrl, goPrev, goNext, onTarget, goBack, closing, hasMore, jumpTo, loadMore } =
    useImageStepper(filters, routeId, folded.batchFrom ? undefined : folded.fold);
  const [stripOn, setStripOn] = useLocalPref("imageView:filmstrip", true);
  // Somewhere for a strip: the image is in the list (or, just into its
  // batch, the rows have the feed it came from and the batch's members while
  // the batch's list loads). On a phone the open details sheet covers it.
  const stripPlaced = index >= 0 || !!folded.batchFrom;
  const stripPossible = stripPlaced && !(phone && infoOpen);
  // R: another random image of the filter the view was opened with (none: any
  // image), in place, whichever page opened the view.
  const { feelLucky } = useLucky(filters, undefined, { inView: true, current: id });
  // Current image document (full doc with tags/rating); refetched after edits.
  const { data, refetch, dataUpdatedAt, error } = useQuery({
    queryKey: imageDocKey(id!),
    queryFn: ({ signal }) => fetchImage(id!, { signal }),
    enabled: !!id,
    // Hidden by the sensitivity filter is an answer, not a failure to retry.
    retry: (n, e) => !isHiddenBySensitivity(e) && n < 3,
    // Matches the neighbour prefetch in useImageStepper, so arriving on a prefetched image
    // reuses the doc instead of refetching it.
    staleTime: IMAGE_DOC_STALE_MS,
  });
  const hasInsights = useInsightsTab();
  // An image counts as opened once it has loaded and stayed a moment, so
  // stepping past it with the arrow keys doesn't. Fire and forget: nothing
  // on screen reads it.
  const viewedId = data?._id;
  useEffect(() => {
    if (!viewedId) return;
    const timer = setTimeout(() => void markImageViewed(viewedId).catch(() => {}), VIEW_DWELL_MS);
    return () => clearTimeout(timer);
  }, [viewedId]);
  const refreshImage = useCallback(() => {
    void refetch();
  }, [refetch]);
  // This document is the source of truth for the open image; every time it
  // changes (after any edit made here, or a server-side effect like AI
  // tagging), the gallery tiles behind the overlay take the same values, but
  // only where this copy is newer than the tile's (a doc served from cache
  // must not roll a fresher tile back).
  useEffect(() => {
    if (data) syncFeedsFromDoc(queryClient, data, dataUpdatedAt);
  }, [data, dataUpdatedAt, queryClient]);
  // Tag edits can move the image in or out of a filtered feed and change tag
  // counts, which a field copy can't express. Refetching the feed right away
  // would drop the open image from the list ImageView steps through (in the
  // untagged view, tagging it is the whole point), so the feeds refetch once,
  // when ImageView closes.
  const feedsDirty = useRef(false);
  const onTagsChanged = useCallback(() => {
    refreshImage();
    feedsDirty.current = true;
  }, [refreshImage]);
  useEffect(
    () => () => {
      if (feedsDirty.current) invalidateFeeds(queryClient);
    },
    [queryClient],
  );

  const score = data?.score ?? 0;
  const quarantined = !!data?.quarantined;

  // A score set here lands on the image's corner as the gallery tile's mark,
  // the details panel open or shut. It stays while the image has one, or
  // (Settings) holds a moment, then fades. It carries the score
  // being set (the cache takes it a tick later) and the image it is for: one
  // stepped to may not be on screen yet, and the mark waits for it. Keyed by
  // a count so a repeat pops it in again.
  const [scoreMark, setScoreMark] = useState<{ id: string; n: number; key: number; leaving: boolean } | null>(null);
  const markShown = !!scoreMark && scoreMark.id === id;
  const [scoreOnImage] = useScoreOnImage();
  const markKept = scoreOnImage === "always";
  const cornerScore = markShown ? scoreMark.n : markKept ? score : 0;
  useEffect(() => {
    if (!scoreMark) return;
    if (!markShown) {
      // Stepped past.
      if (scoreMark.id !== routeId) setScoreMark(null);
      return;
    }
    const timer = scoreMark.leaving
      ? setTimeout(() => setScoreMark(null), MARK_FADE_MS)
      : setTimeout(() => setScoreMark((m) => m && { ...m, leaving: true }), MARK_HOLD_MS);
    return () => clearTimeout(timer);
  }, [scoreMark, markShown, routeId]);

  /** An image's document or tile, whichever is at hand, else read: what a key
   * on it starts from. Not `data`, which is the image on screen's. */
  const knownImage = useCallback(
    (at: string): ImageFields | Promise<ImageFields> =>
      queryClient.getQueryData<ImageDetail>(imageDocKey(at)) ??
      cachedTile(queryClient, at) ??
      queryClient.fetchQuery({ queryKey: imageDocKey(at), queryFn: ({ signal }) => fetchImage(at, { signal }) }),
    [queryClient],
  );
  const refreshDoc = useCallback(
    (at: string) => void queryClient.invalidateQueries({ queryKey: imageDocKey(at), exact: true }),
    [queryClient],
  );

  /** Score image `at` as `n`, or with `digit` what pressing that key means:
   * the score it has clears it. */
  const applyScore = useCallback(
    async (at: string, set: { n: number } | { digit: number }) => {
      // Shown at once, here and on the gallery tile; undone if the write fails.
      try {
        const known = knownImage(at);
        const im = known instanceof Promise ? await known : known;
        const { score: n, done } =
          "n" in set
            ? { score: set.n, done: writeScore(queryClient, im._id, set.n, at) }
            : pressScore(queryClient, im._id, im.score, set.digit, at);
        setScoreMark((m) => (n > 0 ? { id: at, n, key: (m?.key ?? 0) + 1, leaving: false } : null));
        await done;
        refreshDoc(at);
      } catch (e) {
        setScoreMark((m) => (m?.id === at ? null : m));
        push(`Failed to set score: ${errorText(e)}`, "error");
      }
    },
    [knownImage, refreshDoc, push, queryClient],
  );

  const flipQuarantine = useCallback(
    async (at: string) => {
      try {
        const known = knownImage(at);
        const im = known instanceof Promise ? await known : known;
        const { quarantined: next, done } = toggleQuarantine(queryClient, im._id, im.quarantined, at);
        // It stays in the feed this view steps through (dropping it would
        // strand the arrows: the open image no longer has a place in the
        // list), and the feeds refetch when the view closes, as after a tag
        // edit.
        feedsDirty.current = true;
        await done;
        push(`${next ? "Quarantined" : "Restored"} ${imageName(im._id)}`, "info");
        refreshDoc(at);
      } catch (e) {
        push(`Failed to update quarantine: ${errorText(e)}`, "error");
      }
    },
    [knownImage, refreshDoc, push, queryClient],
  );
  // The gallery's steps too, and the other way round; an image it brings
  // back is in the gallery's feeds once they refetch.
  const undoTriage = useTriageUndo(() => {
    feedsDirty.current = true;
  });

  // Held against another image: the pinned one, else one picked here. The
  // view it opens walks on through the list this one was in.
  const location = useLocation();
  const { pin, toggle: togglePin } = useComparePinned();
  const openCompare = useOpenCompare();
  const toGallery = useToGallery();
  const [comparing, setComparing] = useState(false);
  const compareButton = useRef<HTMLButtonElement>(null);
  const ownSteps = useSteps(location) ? (location.state as { steps?: StepList }).steps?.name : undefined;
  const compareWith = (other: string, at = id) => {
    if (at) openCompare([other, at], stepsAround(list, at, ownSteps));
  };
  const askCompare = (at = id) => {
    if (pin && pin.id !== at) compareWith(pin.id, at);
    else setComparing((v) => !v);
  };
  const pinned = { id: id ?? "", width: shown?.width ?? data?.width, height: shown?.height ?? data?.height };
  /** The image as it is pinned, also one stepped to and not on screen yet. */
  const pinOf = (at: string) => {
    const item = at === id ? pinned : list.find((x) => x._id === at);
    return { id: at, width: item?.width, height: item?.height };
  };

  const copyWorkflow = useCallback(async () => {
    if (!id) return;
    let text: string | null | undefined;
    try {
      text = workflowClipboardText(await fetchWorkflow(id));
    } catch (e) {
      push(`Copy failed: ${errorText(e)}`, "error");
      return;
    }
    if (!text) push("No workflow data to copy", "info");
    else await copy(text, "Workflow copied to clipboard");
  }, [id, push, copy]);

  // Blur-up placeholder shown under the original while it loads. Reuses the
  // exact thumb URL the gallery tile rendered (when the feed item is known)
  // so the browser serves it from cache instead of refetching; the thumb is
  // almost always already decoded from scrolling past it in the grid. Read
  // off `shown` (the image on screen), not the route target, which would show
  // the *next* image's thumb under the current one while a step is held.
  // A deep link's image isn't in the feed: its doc carries the URL.
  const thumbUrl = (id && (shown?.thumb_url ?? data?.thumb_url)) || null;
  const [thumbFailed, setThumbFailed] = useState(false);
  useEffect(() => {
    setThumbFailed(false);
  }, [thumbUrl]);

  // The filmstrip's rows: the feed, and the open image's batch under it.
  const stepper = useMemo(() => ({ items: list, index, onPick: jumpTo, loadMore }), [list, index, jumpTo, loadMore]);
  const { feedRow, batchRow, inTheBatch, batchKey, batchScope, move, leave } = useBatchRows({
    id,
    routeId,
    doc: data,
    filters,
    stepper,
    pending,
    thumbUrl,
    folded,
  });

  // The strip is what says the view is in a batch, and its rows the way out:
  // hidden, the view goes back to the feed, and can't go into a batch. Read
  // off where the view is, not the press: a batch asked for before the strip
  // went may be entered after.
  const hiddenInBatch = !stripOn && !!folded.batchFrom;
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  });
  useEffect(() => {
    // Out of the effect, where the redraw at once can't happen.
    if (hiddenInBatch) queueMicrotask(() => leaveRef.current());
  }, [hiddenInBatch]);

  // Find a tag, from the / until the image it was pressed on has its tags on
  // screen (`image` null: the arrows still wait on the list). What is typed
  // meanwhile is for its field, not these shortcuts.
  const findWanted = useRef<{ image: string | null; typed: string } | null>(null);
  const [findAsked, setFindAsked] = useState(0);
  useLayoutEffect(() => {
    if (findWanted.current && findWanted.current.image !== routeId) findWanted.current = null;
  }, [routeId]);
  // This view IS the overlay, so it keeps listening while one is open.
  useHotkeys(
    [
      {
        match: (e) => !!findWanted.current && !error && (e.key.length === 1 || e.key === "Backspace"),
        run: (e) => {
          e.preventDefault();
          if (e.repeat) return;
          const w = findWanted.current!;
          w.typed = e.key === "Backspace" ? w.typed.slice(0, -1) : w.typed + e.key;
        },
      },
      {
        ...IMAGE.step,
        run: (e) => {
          e.preventDefault();
          if (isPrevImage(e.key)) goPrev();
          else goNext();
        },
      },
      {
        ...IMAGE.findTag,
        run: (e) => {
          e.preventDefault();
          const wanted = (findWanted.current = { image: null as string | null, typed: "" });
          setInfoOpen(true);
          onTarget((at) => {
            wanted.image = at;
            setFindAsked((n) => n + 1);
          });
        },
      },
      {
        ...IMAGE.filmstrip,
        run: (e) => {
          e.preventDefault();
          // Held down, F would flicker the strip on and off.
          if (e.repeat || !stripPossible) return;
          setStripOn((on) => !on);
        },
      },
      {
        ...IMAGE.rows,
        run: (e) => {
          // With nowhere to go, the key does what it would.
          const down = e.key === "ArrowDown";
          if ((!down || stripOn) && move(down)) e.preventDefault();
        },
      },
      {
        ...IMAGE.back,
        run: (e) => {
          e.preventDefault();
          if (!e.repeat) goBack();
        },
      },
      {
        ...IMAGE.lucky,
        run: (e) => {
          e.preventDefault();
          if (!e.repeat) void feelLucky();
        },
      },
      { ...IMAGE.pin, run: (e) => { e.preventDefault(); if (!e.repeat) onTarget((at) => togglePin(pinOf(at))); } },
      { ...IMAGE.compare, run: (e) => { e.preventDefault(); if (!e.repeat) onTarget((at) => askCompare(at)); } },
      // Curation: 1-5 set score, 0 or the same digit clears, X quarantines/restores.
      // It acts on the image stepped to, also while the stage still holds the
      // one before (see onTarget).
      {
        ...IMAGE.score,
        run: (e) => {
          e.preventDefault();
          // Held down, it would set and clear the score by turns.
          if (!e.repeat) onTarget((at) => void applyScore(at, { digit: Number(e.key) }));
        },
      },
      {
        ...IMAGE.quarantine,
        run: (e) => {
          e.preventDefault();
          if (!e.repeat) onTarget((at) => void flipQuarantine(at));
        },
      },
    ],
    { overlay: "ignore", paused: closing },
  );
  useHotkeys([{ ...IMAGE.undo, ...undoTriage }], { overlay: "ignore", fields: true, paused: closing });

  // Not when the finger pulled the details sheet, however far it drifted sideways.
  const stepSwipe = useSwipe(() => { if (!justDragged.current) goNext(); }, () => { if (!justDragged.current) goPrev(); });

  const copyAllTags = useCallback(async () => {
    const all = data?.tags ?? [];
    if (!all.length) {
      push("No tags to copy", "info");
      return;
    }
    // Prompt-ready: stored names with parentheses escaped, so a paste into
    // ComfyUI reads `hu_tao_(genshin_impact)` as a tag, not as emphasis;
    // prompted weights kept.
    const text = toPromptText(all, data?.gen?.prompt_weights);
    await copy(text, "Tags copied to clipboard");
  }, [data?.tags, data?.gen?.prompt_weights, push, copy]);

  const copyPath = useCallback(async () => {
    if (data?.path) await copy(data.path, "Path copied to clipboard");
  }, [data?.path, copy]);

  useDocumentTitle(data?.path ? data.path.split(/[\\/]/).pop() : null);
  const { data: libraries } = useLibraries({ poll: false });
  const library = libraries?.find((l) => l._id === data?.library_id);
  const weights = data?.gen?.prompt_weights;
  const flowTags = useMemo(
    () => tagFlow(data?.tags, data?.ai, weights, data?.tagger_blind),
    [data?.tags, data?.ai, weights, data?.tagger_blind],
  );
  // The Tags tab counts what its panel lists: folded boilerplate aside.
  const isBoilerplate = useBoilerplate();
  const shownTagCount = useMemo(
    () => splitBoilerplate(flowTags, (t) => t.raw, isBoilerplate).kept.length,
    [flowTags, isBoilerplate],
  );

  if (!id) return null;

  const fileName = data?.path ? data.path.split(/[\\/]/).pop() : "";
  const rating = pickRating(data);
  const accent = accentFromBlurhash(data?.blurhash);
  // Has the image currently on screen painted?
  const imgLoaded = !!id && loadedId === id;
  // Show the busy hint whenever the stage is not showing a painted copy of the
  // image the URL points at: either holding the previous frame while the next
  // one decodes (`pending`), or a fresh mount with nothing painted yet.
  const busy = pending || !imgLoaded;
  const stageW = shown?.width ?? data?.width;
  const stageH = shown?.height ?? data?.height;
  // On a phone the open details sheet covers the strip's place.
  const stripShown = stripOn && stripPossible;
  // What the stage keeps clear at its foot: the phone sheet's peek, or the
  // filmstrip's feed row (the batch's row under it runs off the screen).
  const stageInset = phone && infoOpen ? SHEET_PEEK : stripShown ? `${FILMSTRIP_ROOM}px` : "0px";
  const swipe = stageSwipe({
    // Just stepped to, the batch's row isn't read yet, but known of: `move` waits.
    below: stripShown && !inTheBatch && !folded.batchFrom && (!!batchRow || folded.hasRow(routeId)),
    above: !!folded.batchFrom,
    move,
  });

  return (
    <div
      // Fixed, not in normal flow: this now mounts *alongside* the gallery
      // (see main.tsx's RootRoutes) rather than replacing it, so it needs to
      // cover the sidebar and grid itself instead of relying on being the only
      // thing on the page.
      data-insight-scope
      className="fixed inset-0 z-[100] overflow-hidden bg-canvas text-white flex"
    >
      {/* Image stage. Swipes count only here: one that starts in the details
          drawer is a scroll, not a step to the next image. */}
      <div
        {...swipe}
        className="flex-1 h-full flex items-center justify-center relative overflow-hidden [container-type:size] transition-[padding] duration-300 ease-out"
        // The image sits above the resting sheet, not under it.
        style={{ ...swipe.style, ...(stageInset !== "0px" ? { paddingBottom: stageInset } : {}) }}
        {...stepSwipe}
      >
        {/* Back icon (overlay) */}
        <button
          onClick={goBack}
          className={`absolute top-4 left-4 z-50 ${OVERLAY_BTN}`}
          aria-label="Back"
        >
          <ArrowLeft />
        </button>
        <ViewContext onBack={goBack} beside={infoOpen && !phone} />
        {quarantined && <QuarantineBar bottom={stageInset} onRestore={() => void flipQuarantine(id)} />}
        {/* Clear of the panel where it slides over the stage. */}
        <div className={`absolute top-4 right-4 z-50 flex h-[42px] items-center gap-1.5 ${infoOpen && !phone ? "sm:max-lg:right-[396px]" : ""}`}>
          <PinButton image={pinned} hint=" (P)" className={STAGE_BTN} size={17} />
          <Tooltip bubble content={pin && pin.id !== id ? "Compare with the pinned image (C)" : "Compare (C)"}>
            <button ref={compareButton} type="button" onClick={() => askCompare()} className={STAGE_BTN} aria-label="Compare" aria-haspopup={pin && pin.id !== id ? undefined : "dialog"} aria-expanded={pin && pin.id !== id ? undefined : comparing}>
              <Columns2 size={17} />
            </button>
          </Tooltip>
          {/* Reopen details panel (overlay when collapsed) */}
          {!infoOpen && (
            <button onClick={open} className={STAGE_BTN} aria-label="Show details">
              <PanelIcon size={17} />
            </button>
          )}
        </div>
        {/* An image the sensitivity filter hides (a link to it, or the open
            image when the filter changed): said so, over the empty stage. */}
        {isHiddenBySensitivity(error) && (
          <div role="status" className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-canvas text-muted">
            <EyeOff size={28} className="text-faint" />
            <span>Hidden by the sensitivity filter</span>
          </div>
        )}
        {/* The stage renders off `id` alone, never off the fetched doc: keeping
            this <img> element mounted across navigations is what makes the
            browser hold the previous frame on screen until the next one has
            decoded, instead of flashing an empty stage. */}
        <div
          className="relative flex items-center justify-center"
          // Grows to the largest box of the image's shape the stage holds (up
          // to 2x its pixels, so a small image doesn't turn to mush), instead
          // of stopping at its natural size. Unknown size: natural, as before.
          style={
            stageW && stageH
              ? { aspectRatio: `${stageW} / ${stageH}`, width: `min(100cqw, 100cqh * ${stageW / stageH}, ${stageW * 2}px)` }
              : undefined
          }
        >
          {/* Ambient glow: a blurred accent panel matching the image box.
                The blur spreads the primary colour outward from every edge, so
                the whole image acts as the light source (not a centre point).
                Blooms in only once the image has loaded. */}
          {accent && (
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 z-0 blur-[80px] transition-all duration-1000 ease-out ${
                imgLoaded ? "opacity-60 scale-110" : "opacity-0 scale-90"
              }`}
              style={{ background: accent }}
            />
          )}
          {/* Dithers the glow's banding; fades out past where it reaches. */}
          {accent && (
            <div
              aria-hidden="true"
              className={`grain pointer-events-none absolute -inset-[40%] z-0 transition-opacity duration-1000 ${
                imgLoaded ? "opacity-[0.02]" : "opacity-0"
              }`}
              style={{ maskImage: "radial-gradient(closest-side, black 70%, transparent)" }}
            />
          )}
          {/* Blur-up placeholder: the (already-cached) thumbnail, blurred and
              slightly scaled up to hide its soft edge. Sits in normal flow;
              it is what defines the box while the original is absolutely
              positioned on top of it. Sized off the *original*'s dimensions
              (from the fetched doc), not the thumbnail's own; the thumbnail
              is downscaled, so sizing off its intrinsic pixels would render
              the whole stage at thumbnail resolution on a large viewport,
              and a missing/failed thumbnail file (no intrinsic size at all)
              would otherwise collapse the box to 0×0 and hide the original
              underneath forever. Opacity, not unmount, on error, so the
              width/height-derived box size survives a failed load. */}
          {thumbUrl && (
            <img
              src={thumbUrl}
              alt=""
              aria-hidden="true"
              width={shown?.width ?? data?.width ?? undefined}
              height={shown?.height ?? data?.height ?? undefined}
              onError={() => setThumbFailed(true)}
              className={`${stageW && stageH ? "w-full h-full" : "max-w-full max-h-dvh w-auto h-auto"} object-contain blur-xl scale-105 transition-opacity duration-300 ${
                imgLoaded || thumbFailed ? "opacity-0" : "opacity-100"
              }`}
            />
          )}
          <img
            src={fileUrl ?? undefined}
            data-insight-image={infoOpen && !pending ? id : undefined}
            alt="image"
            onLoad={() => setLoadedId(id ?? null)}
            // Absolutely positioned over the blurred thumb, which owns the
            // box's size. Hidden (not just dimmed) until it has actually
            // painted, so the browser's line-by-line JPEG decode is never
            // visible; only the blurred thumb is, until the swap.
            // Gated on `pending` only once loaded: when stepping, the src
            // only changes once the image has already decoded, so fading it
            // in would hide a frame that is ready to paint. The dim marks a
            // frame that is *stale*, held while the next one loads.
            className={`absolute inset-0 z-10 w-full h-full object-contain transition-opacity duration-200 ${
              !imgLoaded ? "opacity-0" : pending ? "opacity-40" : "opacity-100"
            }`}
          />
          {/* One live region, mounted for good: a region that appears with
              its text already in is often not read out. */}
          <span role="status" className="sr-only">
            {markShown ? `Score ${scoreMark.n} of 5` : ""}
          </span>
          {cornerScore > 0 && (
            <div
              key={markShown ? scoreMark.key : "kept"}
              aria-hidden="true"
              data-score-mark
              // On the image's own corner. What lies over the stage pushes it
              // in only as far as it covers the image, which is centred there:
              // the panel where it slides over, and the quarantine bar.
              className={`${markShown ? "score-stamp" : ""} pointer-events-none absolute right-4 z-30 transition-opacity duration-300 ${
                infoOpen && !phone ? "sm:max-lg:right-[max(16px,calc(396px-(100cqw-100%)/2))]" : ""
              } ${markShown && scoreMark.leaving && !markKept ? "opacity-0" : ""}`}
              style={{ bottom: quarantined ? "max(12px, calc(52px - (100cqh - 100%) / 2))" : "12px" }}
            >
              <ScoreMark score={cornerScore} className="text-[44px]" />
            </div>
          )}
          {/* Busy hint for the cases that can still make you wait: opening
                the view cold, or stepping past the preload window. The delayed
                transition means an instant swap never flashes a spinner. */}
          <div
            aria-hidden={!busy}
            className={`pointer-events-none absolute inset-0 z-20 flex items-center justify-center transition-opacity duration-200 ${
              busy ? "opacity-100 delay-200" : "opacity-0 delay-0"
            }`}
          >
            <div className="h-8 w-8 rounded-full border-2 border-white/25 border-t-white/90 animate-spin" />
          </div>
        </div>
        {/* Above the image (z-10), and clear of the panel where it slides
            over the stage. */}
        <div
          className={`pointer-events-none absolute inset-0 z-30 flex items-center justify-between px-2 ${
            infoOpen && !phone ? "sm:max-lg:right-[380px]" : ""
          }`}
        >
          <button
            disabled={index <= 0}
            onClick={goPrev}
            className={`pointer-events-auto ${OVERLAY_BTN}`}
            aria-label="Previous"
          >
            <ChevronLeft />
          </button>
          <button
            disabled={index < 0 || (index >= list.length - 1 && !hasMore)}
            onClick={goNext}
            className={`pointer-events-auto ${OVERLAY_BTN}`}
            aria-label="Next"
          >
            <ChevronRight />
          </button>
        </div>
        {/* Under the phone's sheet it stays until the sheet is over it, and is
            there as it slides away, so its rows neither vanish nor pop in. */}
        {stripPlaced && (
          <div
            className={`${stripPossible ? "" : "invisible [transition:visibility_0s_300ms]"} absolute bottom-0 right-0 z-40 flex items-center gap-1 pl-2 pr-1 ${
              infoOpen && !phone ? "sm:max-lg:right-[380px]" : ""
            }`}
            style={stripOn ? { left: 0, height: FILMSTRIP_ROOM } : { height: 32 }}
          >
            {stripOn && (
              <div className="min-w-0 flex-1">
                <FilmStripRows
                  feedRow={feedRow}
                  batchRow={batchRow}
                  inTheBatch={inTheBatch}
                  batchKey={batchKey}
                  oneRow={batchPlacement === "feed"}
                />
              </div>
            )}
            {/* Strip toggle: quiet, beside the strip, never over a tile; F does the same. */}
            <Tooltip content={`${stripOn ? "Hide" : "Show"} filmstrip (F)`} bubble side="up" className="shrink-0">
              <button
                onClick={() => setStripOn((on) => !on)}
                className="rounded p-1 text-white/30 transition-colors hover:text-white/80"
                aria-label={stripOn ? "Hide filmstrip" : "Show filmstrip"}
                aria-pressed={stripOn}
              >
                <GalleryHorizontal className="h-4 w-4" />
              </button>
            </Tooltip>
          </div>
        )}
      </div>
      {/* Details sidebar: docked on desktop, slide-over drawer on mobile */}
      <aside
        ref={asideRef}
        role="region"
        aria-label="Image details"
        className={
          phone
            ? `fixed inset-x-0 bottom-0 z-[60] h-[92dvh] flex flex-col rounded-t-2xl border-t border-line-strong bg-surface transition-transform duration-300 ease-out ${
                // Closed, it sits just below the screen: no shadow up over the image.
                infoOpen || dragging ? "shadow-xl shadow-black/50" : ""
              }`
            : `fixed lg:static inset-y-0 right-0 z-[60] h-dvh lg:h-full w-full sm:w-[380px] lg:w-[400px] lg:shrink-0 flex flex-col border-l border-line bg-surface shadow-xl shadow-black/30 lg:shadow-none transition-transform duration-300 ease-out lg:transition-none ${
                infoOpen ? "translate-x-0 lg:flex" : "translate-x-full lg:hidden"
              }`
        }
        style={sheetStyle}
      >
        {phone && (
          <div {...sheetDrag} className="flex shrink-0 justify-center pt-1.5">
            <button
              type="button"
              onClick={() => setSheet(sheet === "full" ? "peek" : "full")}
              className="flex h-5 w-16 items-center justify-center"
              aria-label={sheet === "full" ? "Lower details" : "Raise details"}
            >
              <span className="h-1 w-10 rounded-full bg-line-strong" />
            </button>
          </div>
        )}
        {data && (
          <>
            {/* Header: filename + quick actions */}
            <div {...sheetDrag} className="px-4 py-3 max-sm:pt-1 border-b border-line shrink-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div
                    className="text-sm font-semibold truncate"
                  >
                    {fileName}
                  </div>
                  <div className="text-xs text-muted mt-0.5">
                    {data.width}×{data.height} ·{" "}
                    {Math.round((data.size || 0) / 1024)} KB
                  </div>
                  {library && (
                    <Link
                      to={libraryPageHref(library._id)}
                      className="mt-0.5 flex items-center gap-1 min-w-0 text-xs text-muted hover:text-white"
                    >
                      <FolderOpen size={12} className="shrink-0" />
                      <span className="truncate">{library.name || library.path}</span>
                    </Link>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <ReferenceButton imageId={data._id} className="p-2 rounded-lg text-muted hover:text-white hover:bg-raised transition-colors" />
                  <a
                    href={fileUrl || imageFileUrl(data._id)}
                    download={fileName || ""}
                    className="p-2 rounded-lg text-muted hover:text-white hover:bg-raised transition-colors"
                    aria-label="Download original"
                  >
                    <Download size={16} />
                  </a>
                  <button
                    onClick={() => setInfoOpen(false)}
                    className="p-2 rounded-lg text-muted hover:text-white hover:bg-raised transition-colors"
                    aria-label="Collapse panel"
                  >
                    <PanelIcon size={16} />
                  </button>
                </div>
              </div>
              <ImagePath key={data._id} path={data.path} onCopy={() => void copyPath()} />
            </div>

            {/* Scrollable body */}
            {/* Flat sections split by rules: the sidebar is already a panel,
                so boxing each section again read as cards inside a card. */}
            <div
              // At peek the sheet's lower part is below the screen, so the
              // whole of it drags: a swipe up pulls it up to read, not a
              // scroll of content that can't be reached. Sideways stays the
              // browser's, for the batch strip and other rows that scroll.
              {...(sheet === "peek" && phone ? { ...sheetDrag, style: { touchAction: "pan-x" } } : {})}
              ref={setPanelScroller}
              className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable]"
            >
              <PanelFit.Provider value={panelFit}>
                <CharacterHoverProvider>
                  <div ref={setPanelContent}>
                    <div className="divide-y divide-line border-b border-line">
                      {/* Who is in it, first, like a photo app's people */}
                      <ImageCharacters imageId={data._id} tags={data.tags} quarantined={!!data.quarantined} />

                      {/* Curation in one row: rating, score, quarantine. Its
                          controls say what they are, so the row needs no labels. */}
                      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
                        <RatingEditor
                          id={data._id}
                          docId={id!}
                          value={rating}
                          onDone={refreshImage}
                        />
                        <div className="flex items-center gap-1">
                          <ScorePicker value={score} onSet={(n) => void applyScore(id, { n })} />
                          <Tooltip content={quarantined ? "Restore (X)" : "Quarantine (X)"} bubble className="ml-1">
                            <button
                              type="button"
                              onClick={() => void flipQuarantine(id)}
                              aria-pressed={quarantined}
                              aria-label={quarantined ? "Restore" : "Quarantine"}
                              className={`p-2 rounded-lg transition-colors ${
                                quarantined
                                  ? "bg-amber-900/40 text-amber-200 hover:bg-amber-900/60"
                                  : "text-muted hover:text-white hover:bg-raised"
                              }`}
                            >
                              <Ban size={16} />
                            </button>
                          </Tooltip>
                        </div>
                      </div>
                    </div>

                    <DetailTabs
                      imageId={data._id}
                      hasGen={!!data.gen?.source}
                      insights={hasInsights
                        ? <Suspense fallback={null}><FeedbackPanel preview={!phone || sheet === "full"} key={data._id} imageId={data._id} /></Suspense>
                        : undefined}
                      tagCount={shownTagCount}
                      generation={
                        <GenPanel
                          imageId={data._id}
                          docId={id!}
                          gen={data.gen}
                          width={data.width ?? undefined}
                          height={data.height ?? undefined}
                          onCopyAll={() => void copyWorkflow()}
                          batchScope={batchScope}
                          thumbUrl={data.thumb_url}
                          genBatch={data.gen_batch}
                          hiddenSpans={data.hidden_spans}
                          hiddenLevel={data.hidden_level}
                          hiddenBlur={data.hidden_blur}
                        />
                      }
                      tags={
                        // Keyed: an AI job belongs to the image it was started on.
                        <TagsSection
                          key={data._id}
                          id={data._id}
                          onCopyAll={() => void copyAllTags()}
                          onChange={onTagsChanged}
                          tags={flowTags}
                          finding={{
                            asked: findAsked,
                            take: () => {
                              const w = findWanted.current;
                              if (!w || w.image !== id) return null;
                              findWanted.current = null;
                              return w.typed;
                            },
                            // At its peek a phone's sheet has the lower tags off the screen.
                            onOpen: () => { if (phone) setSheet("full"); },
                          }}
                        />
                      }
                    />
                  </div>
                </CharacterHoverProvider>
              </PanelFit.Provider>
            </div>
          </>
        )}
      </aside>
      {/* Out of the stage: a swipe over it would step the image too. */}
      <CompareWith
        anchor={compareButton}
        open={comparing}
        onClose={() => setComparing(false)}
        imageId={id}
        list={list}
        onPick={(other) => compareWith(other)}
        onGallery={() => {
          if (pin?.id !== id) togglePin(pinned);
          toGallery();
        }}
      />
      <FloatingPin
        current={id}
        bottom={stageInset}
        // A phone's details sheet goes over it.
        className={phone ? "z-[55]" : "z-[70]"}
        name="Compare with the pinned image"
        onPress={(other) => compareWith(other)}
      />
    </div>
  );
}
