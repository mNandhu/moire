import { useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { inDialog, isTextEntry } from "@/lib/dom";
import { undoKey } from "@/lib/undoKey";
import type { Hotkey } from "@/hooks/useHotkeys";
import { listedInFeeds } from "@/features/images/lib/feedCache";
import { undoneText, undoTriage } from "@/features/images/lib/triageUndo";

/**
 * Ctrl+Z over the images: takes back the last score or quarantine, and says
 * so. Returns the key's binding, for a `useHotkeys` with `fields: true` (a
 * slider or a checkbox left focused has no undo of its own; a text field
 * keeps its). `onListsStale`: the feeds no longer show what the server has
 * (an image is back out of quarantine, say).
 */
export function useTriageUndo(onListsStale: () => void): Pick<Hotkey, "mods" | "match" | "run"> {
  const qc = useQueryClient();
  const { push } = useToast();
  const stale = useRef(onListsStale);
  stale.current = onListsStale;
  const undo = useCallback(async () => {
    const res = await undoTriage(qc);
    if (!res) return;
    if (res.undone.length || res.skipped.length) push(undoneText(res), "info");
    if (res.failed.length) push(`Failed to undo: ${errorText(res.error)}`, "error");
    // A score shows on its tile already; one whose image left the list with
    // it (Unscored) has to be read back in.
    if (res.kind === "quarantine" || res.undone.some((c) => !listedInFeeds(qc, c.id))) stale.current();
  }, [qc, push]);
  return {
    mods: "any",
    match: (e) => undoKey(e) === "undo" && !inDialog(e.target) && !isTextEntry(e.target),
    run: (e) => {
      e.preventDefault();
      // Held down, it would take back step after step.
      if (!e.repeat) void undo();
    },
  };
}
