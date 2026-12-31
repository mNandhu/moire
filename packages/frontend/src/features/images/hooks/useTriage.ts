import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { cachedTile, feedsReading, invalidateFeeds, takeImageOut } from "@/features/images/lib/feedCache";
import { batchStripQuery } from "@/features/images/lib/batchStrip";
import { batchMembersQuery } from "./useBatchMembers";
import { pressScore, putTriage } from "@/features/images/lib/triageImage";
import { imageName } from "@/features/images/lib/triageUndo";
import { recordTriage } from "@/features/images/lib/triageHistory";
import { nextFocusIndex, type GridNavKey } from "@/features/images/lib/gridNav";
import { GALLERY, TRIAGE } from "@/lib/shortcuts";
import type { FeedItem } from "@/features/images/lib/imageFilter";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useOverlayOpen } from "@/lib/backgroundLocation";
import { useComparePinned } from "@/features/compare/hooks/useComparePinned";
import { stepsAround } from "@/features/compare/lib/steps";

/** What a key acts on: a tile, and the image it is showing. */
type Target = { tile: FeedItem; image: FeedItem };

const pinOf = ({ _id, width, height }: FeedItem) => ({ id: _id, width, height });

/**
 * Keyboard triage on the gallery's tiles: arrows move the focus, 0-5 score
 * (the score an image has clears it), X/Delete quarantines (or restores, in
 * the quarantined view) and Enter opens the focused tile. On a batch's tile
 * they act on the one image it is showing, read at the keypress: hovering
 * cycles through the batch (useBatchScrub), and the write must not follow it.
 * Score and quarantine act on the focused tile or, when the mouse moved since
 * the last arrow key, on the tile under the pointer, so triage needs no image
 * view and no arrowing to a tile first. Only one of the
 * two is ever live: moving the mouse clears the focus ring (so it never marks
 * a tile the keys no longer act on), and an arrow key takes over again from
 * the hovered tile. The page owns `focusedIndex` (-1 = none); this keeps it in
 * range, clears it while triage is off and scrolls the focused tile into view.
 */
export function useTriage({
  items,
  focusedIndex,
  setFocusedIndex,
  enabled,
  quarantined,
  gridColsRef,
  getScrollContainer,
  openTile,
  peekQuery,
}: {
  items: FeedItem[];
  focusedIndex: number;
  setFocusedIndex: Dispatch<SetStateAction<number>>;
  enabled: boolean;
  /** The quarantined view: X restores instead. */
  quarantined: boolean;
  /** The column count the grid packed (VirtualizedGrid's `onColumns`). */
  gridColsRef: { readonly current: number };
  getScrollContainer: () => HTMLElement | null;
  openTile: (id: string) => void;
  /** The gallery's filters, as a batch's members are read under
   * (`serializeFiltersForPeek`). */
  peekQuery: string;
}) {
  const { push } = useToast();
  const { toggle: togglePin, compare } = useComparePinned();
  const queryClient = useQueryClient();

  // Where the mouse pointer last was, and whether it moved after the last
  // arrow key. The tile under it is looked up at keypress (hovered), not
  // stored on pointerover: a wheel scroll or a quarantined tile dropping out
  // moves tiles under a resting pointer without a new pointer event.
  const pointer = useRef({ x: NaN, y: NaN, live: false });
  const focusedRef = useRef(focusedIndex);
  focusedRef.current = focusedIndex;
  // An image open over the gallery owns the pointer: moves made in it must
  // not aim the keys at the tile beneath once it closes.
  const overlayOpen = useOverlayOpen();
  const tracking = enabled && !overlayOpen;
  useEffect(() => {
    if (!tracking) return;
    const p = pointer.current;
    const onMove = (e: PointerEvent) => {
      // A tap is no hover: it leaves no pointer resting over a tile.
      if (e.pointerType === "touch") return;
      // Only a real move: a browser may send one for content scrolled under a
      // resting pointer (an arrow key's scroll), which must not take over.
      if (e.clientX === p.x && e.clientY === p.y) return;
      p.x = e.clientX;
      p.y = e.clientY;
      p.live = true;
      if (focusedRef.current >= 0) setFocusedIndex(-1);
    };
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget) p.live = false; // left the window
    };
    const onBlur = () => {
      p.live = false;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerout", onOut);
    window.addEventListener("blur", onBlur);
    return () => {
      p.live = false;
      p.x = p.y = NaN;
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerout", onOut);
      window.removeEventListener("blur", onBlur);
    };
  }, [tracking, setFocusedIndex]);

  const targetOf = useCallback(
    (el: Element | null | undefined): Target | undefined => {
      const id = el?.getAttribute("data-tile-id");
      const tile = id ? items.find((x) => x._id === id) : undefined;
      if (!tile) return undefined;
      const shown = el?.getAttribute("data-shown-id") ?? id;
      const image = shown === id ? tile : cachedTile(queryClient, shown!);
      return image && { tile, image };
    },
    [items, queryClient],
  );

  /** The tile under the pointer, if the pointer is the latest input. Anything
   * drawn over the grid (a menu, a dialog) hides the tile beneath it. */
  const hovered = useCallback((): Target | undefined => {
    const p = pointer.current;
    if (!p.live) return undefined;
    return targetOf(document.elementFromPoint(p.x, p.y)?.closest("[data-tile-id]"));
  }, [targetOf]);

  /** What a score or quarantine key acts on: the hovered tile, else the
   * focused one (still cycling if the pointer was left on it). */
  const triageTarget = useCallback((): Target | undefined => {
    const over = hovered();
    if (over || focusedIndex < 0) return over;
    const el = getScrollContainer()?.querySelector(`[data-tile-index="${focusedIndex}"]`);
    // On the grid, the tile says what it shows (nothing to act on while that
    // is an image just taken out); scrolled out of it, it shows its own.
    if (el) return targetOf(el);
    const tile = items[focusedIndex];
    return tile && { tile, image: tile };
  }, [hovered, targetOf, getScrollContainer, items, focusedIndex]);

  // Images whose quarantine write is in flight: a second X before the feed
  // re-renders must not send it twice.
  const pending = useRef(new Set<string>());

  const triageScore = useCallback(
    async ({ image }: Target, digit: number) => {
      // Every cached copy, the open-image document included, so ImageView
      // shows the new score too; undone if the write fails.
      try {
        await pressScore(queryClient, image._id, image.score, digit).done;
      } catch (e) {
        push(`Failed to set score: ${errorText(e)}`, "error");
      }
    },
    [queryClient, push],
  );

  const triageQuarantine = useCallback(
    async ({ tile, image }: Target) => {
      // Default feed quarantines; the quarantined view restores. Either way the
      // image leaves the current list: a batch's tile stays with its next
      // image, any other goes, the focus kept on the same tile (or, if it was
      // the one dropped, in range).
      const next = !quarantined;
      const removed = items.indexOf(tile);
      if (removed < 0 || pending.current.has(image._id)) return;
      pending.current.add(image._id);
      const batch = tile.group_id && (tile.group_count ?? 1) > 1 ? tile.group_id : null;
      const run = async () => {
        let follows: FeedItem | undefined;
        if (batch) {
          const members = batchMembersQuery(batchStripQuery({ groupId: batch }, peekQuery));
          if (image._id === tile._id) {
            const mates = await queryClient.fetchQuery(members).catch(() => undefined);
            follows = mates?.find((m) => m._id !== image._id);
          }
          // One read before the write would bring the image back.
          await queryClient.cancelQueries({ queryKey: members.queryKey, exact: true });
        }
        // Only the grouped view's tiles carry a count: from the flat feed, a
        // grouped view cached beside it can't be brought up to date here.
        const view = tile.group_count == null ? undefined : { peek: peekQuery, groupId: batch, next: follows };
        // A feed read under way (an undo's, the next page's) lists it still.
        const reading = feedsReading(queryClient);
        const exact = takeImageOut(queryClient, image._id, view);
        if (!batch) {
          setFocusedIndex((i) => (i < 0 ? i : i > removed ? i - 1 : Math.min(i, items.length - 2)));
        }
        const change = await putTriage(queryClient, "quarantine", image._id, Number(next));
        if (!exact || reading) invalidateFeeds(queryClient);
        return [change];
      };
      try {
        await recordTriage(queryClient, "quarantine", run);
        // Named, since a hovered tile has no focus ring to say which it was.
        push(`${next ? "Quarantined" : "Restored"} ${imageName(image._id)}`, "info");
      } catch (e) {
        push(`Failed: ${errorText(e)}`, "error");
        // Back where the server still has it, in every list it was taken from.
        invalidateFeeds(queryClient);
      } finally {
        pending.current.delete(image._id);
      }
    },
    [items, quarantined, peekQuery, queryClient, push, setFocusedIndex],
  );

  useEffect(() => {
    if (!enabled) setFocusedIndex(-1);
  }, [enabled, setFocusedIndex]);

  useHotkeys(
    [
      {
        ...GALLERY.move,
        run: (e) => {
          e.preventDefault();
          // The keys take over from the pointer until it moves again, starting
          // on the tile it points at rather than back at the first one.
          const over = hovered();
          pointer.current.live = false;
          if (over) {
            setFocusedIndex(items.indexOf(over.tile));
            return;
          }
          const key = e.key as GridNavKey;
          const cols = gridColsRef.current;
          setFocusedIndex((prev) => nextFocusIndex(prev, key, cols, items.length));
        },
      },
      {
        ...TRIAGE.score,
        run: (e) => {
          const it = triageTarget();
          if (!it) return;
          e.preventDefault();
          // Held down, it would set and clear the score by turns.
          if (!e.repeat) void triageScore(it, Number(e.key));
        },
      },
      {
        ...TRIAGE.quarantine,
        run: (e) => {
          const it = triageTarget();
          if (!it) return;
          e.preventDefault();
          // Held down, it would take out image after image.
          if (!e.repeat) void triageQuarantine(it);
        },
      },
      {
        ...TRIAGE.pin,
        run: (e) => {
          const it = triageTarget();
          if (!it) return;
          e.preventDefault();
          if (!e.repeat) togglePin(pinOf(it.image));
        },
      },
      {
        ...TRIAGE.compare,
        run: (e) => {
          const it = triageTarget();
          if (!it) return;
          e.preventDefault();
          if (!e.repeat) compare(pinOf(it.image), stepsAround(items, it.image._id));
        },
      },
      {
        // The tile that receives focus is ThumbnailTile's wrapper <div
        // tabIndex={-1}>, not the inner <button>, so there is no default
        // activation to fall back on, arrowing to a tile and pressing Enter
        // did nothing at all.
        ...GALLERY.open,
        run: (e) => {
          const it = focusedIndex >= 0 ? items[focusedIndex] : undefined;
          if (!it) return;
          e.preventDefault();
          openTile(it._id);
        },
      },
    ],
    { enabled },
  );

  useEffect(() => {
    if (focusedIndex < 0) return;
    const sc = getScrollContainer();
    const focusEl = () => {
      const el = sc?.querySelector(
        `[data-tile-index="${focusedIndex}"]`,
      ) as HTMLElement | null;
      if (el) {
        el.focus?.({ preventScroll: true });
        el.scrollIntoView({ block: "nearest" });
      }
      return !!el;
    };
    if (!focusEl()) {
      const id = setTimeout(focusEl, 80);
      return () => clearTimeout(id);
    }
  }, [focusedIndex, getScrollContainer]);
}
