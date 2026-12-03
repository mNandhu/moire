import { Section } from "@/components/ui/Card";
import { ChoiceCards } from "@/components/ui/ChoiceCards";
import { useBatchPlacement, type BatchPlacement } from "@/features/images/hooks/useBatchPlacement";
import { BatchPlacementPreview } from "@/features/images/components/viewer/BatchPlacementPreview";

const PLACEMENTS = [
  { value: "row", label: "Own row", keys: ["↓", "↑"], preview: <BatchPlacementPreview placement="row" /> },
  { value: "feed", label: "In the feed", keys: ["←", "→"], preview: <BatchPlacementPreview placement="feed" /> },
] as const;

/**
 * How the image view looks and moves. Kept on this device and applied at
 * once, like Tag Colours.
 */
export function ImageViewSection() {
  const [placement, setPlacement] = useBatchPlacement();
  return (
    <Section title="Batches in the filmstrip" description="Applies right away, on this device.">
      <ChoiceCards<BatchPlacement>
        name="batch-placement"
        aria-label="Batches in the filmstrip"
        value={placement}
        onChange={setPlacement}
        options={PLACEMENTS}
      />
    </Section>
  );
}
