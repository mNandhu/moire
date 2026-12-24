import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { errorText } from "@/lib/api";
import { writeImageFields } from "@/features/images/lib/feedCache";
import { imageDocKey } from "@/features/images/lib/imageApi";
import { setRating as apiSetRating } from "@/features/images/lib/imageMutations";
import { RATING_OPTIONS, ratingBadgeClass } from "@/lib/rating";
import { useToast } from "@/components/ui/Toasts";
import { Picker } from "@/components/ui/Picker";

export function RatingEditor({
  id,
  docId,
  value,
  onDone,
}: {
  id: string;
  /** The id as spelled in the route: the key ImageView's doc is cached under. */
  docId: string;
  value: string;
  onDone: () => void;
}) {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const v = (value || "-").trim() || "-";

  const setRating = async (next: string) => {
    if (next === v) return;
    setSaving(true);
    // Shown at once, here and on the gallery tile; undone if the write fails.
    try {
      let stored = next;
      await writeImageFields(
        queryClient,
        id,
        { rating: next },
        async () => {
          stored = await apiSetRating(id, next);
        },
        docId,
      );
      // Unrated brings back the AI tagger's pick: show what the server stored,
      // and refetch the document for its rating_manual.
      if (stored !== next) await writeImageFields(queryClient, id, { rating: stored }, async () => {}, docId);
      void queryClient.invalidateQueries({ queryKey: imageDocKey(docId), exact: true });
      push("Rating updated", "success");
      onDone();
    } catch (e) {
      push(`Failed to update rating: ${errorText(e)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Picker
      aria-label="Change rating"
      value={v}
      disabled={saving}
      onChange={(next) => void setRating(next)}
      options={RATING_OPTIONS}
      className="inline-block group"
      portal
      trigger={() => (
        <span
          className={`px-3 py-1 rounded-full text-xs border flex items-center gap-1.5 transition-all duration-200 ${ratingBadgeClass(
            v,
          )} ${saving ? "opacity-50" : "group-hover:scale-[1.02] group-hover:brightness-110"}`}
        >
          <span className="font-medium">{v === "-" ? "Unrated" : v}</span>
          <ChevronDown size={12} className="opacity-70" />
        </span>
      )}
    />
  );
}
