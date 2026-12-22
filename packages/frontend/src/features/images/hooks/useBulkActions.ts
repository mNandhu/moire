import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toasts";
import { postAiTag } from "@/features/ai/lib/ai";
import { ApiError, errorText } from "@/lib/api";
import { runBulk, type BulkResult } from "@/features/images/lib/bulk";
import { IMAGE_DOC_PREFIX, invalidateFeeds, removeImagesFromFeeds } from "@/features/images/lib/feedCache";
import { bulkManualTags } from "@/features/images/lib/imageMutations";
import { recordTriage, type TriageChange } from "@/features/images/lib/triageHistory";
import { sendTriage } from "@/features/images/lib/triageImage";

/**
 * The gallery's actions on a selection: quarantine/restore, AI tagging and
 * the bulk tag editor (whose open state lives here too).
 */
export function useBulkActions({
  selection,
  setSelectionMode,
}: {
  selection: Set<string>;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
}) {
  const { push } = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();

  // ImageView reads the full doc from its own cache entry; one pass over the
  // cache, not one per selected image.
  const dropDocs = useCallback(
    (ids: string[]) => {
      const picked = new Set(ids);
      void queryClient.invalidateQueries({
        queryKey: IMAGE_DOC_PREFIX,
        predicate: (q) => q.queryKey.length === 2 && picked.has(q.queryKey[1] as string),
      });
    },
    [queryClient],
  );

  // These still go through runBulk rather than Promise.all: a thousand selected
  // images used to mean a thousand simultaneous requests at a single-writer
  // SQLite backend, and one rejection hid which writes had already landed.
  // Bounded concurrency plus a per-id account is strictly better, and costs the
  // caller nothing.
  const runBulkQuarantine = useCallback(
    async (ids: string[], next: boolean) => {
      const verb = next ? "Quarantine" : "Restore";
      const ok = await confirm({
        title: `${verb} ${ids.length} selected image${ids.length === 1 ? "" : "s"}?`,
        message: next
          ? "Quarantined images are hidden from the gallery until restored."
          : undefined,
        confirmLabel: verb,
        tone: next ? "warning" : "default",
      });
      if (!ok) return;
      // Either way the tiles leave the current list, so drop them from the
      // cached feeds and the grid updates without a refresh, the way
      // single-image triage does.
      removeImagesFromFeeds(queryClient, ids);
      // One step of Ctrl+Z, of the images it changed.
      let res: BulkResult = { ok: [], failed: [] };
      await recordTriage(queryClient, "quarantine", async () => {
        const changes: TriageChange[] = [];
        res = await runBulk(ids, async (id) => {
          changes.push(await sendTriage(queryClient, "quarantine", id, Number(next)));
        });
        return changes;
      });
      dropDocs(ids);
      invalidateFeeds(queryClient);

      if (res.failed.length) {
        // Stay in selection mode on a partial failure. Leaving it drops the
        // selection (see useSelectionMode), which would report "912 done, 88
        // failed" and simultaneously throw away the only handle on those 88.
        push(`${res.ok.length} done, ${res.failed.length} failed`, "error");
        return;
      }
      setSelectionMode(false);
      push(
        `${next ? "Quarantined" : "Restored"} ${ids.length} image${ids.length === 1 ? "" : "s"}`,
        "success",
      );
    },
    [queryClient, setSelectionMode, push, confirm, dropDocs],
  );

  const runBulkTag = useCallback(
    async (ids: string[]) => {
      const ok = await confirm({
        title: `Run AI tagging for ${ids.length} selected image${ids.length === 1 ? "" : "s"}?`,
        confirmLabel: "Run tagging",
      });
      if (!ok) return;
      try {
        await postAiTag(ids);
        push(`Queued AI tagging for ${ids.length} images`, "success");
        setSelectionMode(false);
      } catch (e) {
        push(`Failed to start AI job: ${errorText(e)}`, "error");
      }
    },
    [push, setSelectionMode, confirm],
  );

  // One request, applied in chunks (see image_tags.bulk_manual): a failure
  // part-way keeps the chunks before it and says how far it got, and running
  // it again finishes it. The selection stays either way: tagging the keepers
  // is usually followed by acting on the rest.
  const [bulkTagOpen, setBulkTagOpen] = useState(false);
  const runBulkManualTags = useCallback(
    async (edit: { add: string[]; remove: string[] }) => {
      const ids = Array.from(selection);
      const refresh = () => {
        invalidateFeeds(queryClient);
        dropDocs(ids);
      };
      try {
        const res = await bulkManualTags(ids, edit);
        refresh();
        push(
          `Updated tags on ${res.modified} of ${ids.length} image${ids.length === 1 ? "" : "s"}`,
          "success",
        );
        return true;
      } catch (e) {
        // A refused request (4xx) wrote nothing; any other failure may have
        // stopped after some chunks were applied.
        if (!(e instanceof ApiError && e.status < 500)) refresh();
        push(`Failed to update tags: ${errorText(e)}`, "error");
        return false;
      }
    },
    [selection, queryClient, push, dropDocs],
  );

  return { runBulkQuarantine, runBulkTag, runBulkManualTags, bulkTagOpen, setBulkTagOpen };
}
