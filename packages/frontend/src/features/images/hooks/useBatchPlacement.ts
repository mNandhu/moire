import { useLocalPref } from "@/hooks/useLocalPref";

/** Where the image view's filmstrip shows the open image's batch: a row of
 * its own under the feed (Down walks it), or gathered into the feed row. */
export type BatchPlacement = "row" | "feed";

const parse = (text: string): BatchPlacement => (text === "feed" ? "feed" : "row");

/** The batch placement, kept on this device (Settings, Appearance). */
export function useBatchPlacement() {
  return useLocalPref<BatchPlacement>("moire.imageView.batches", "row", { parse, serialize: (v) => v });
}
