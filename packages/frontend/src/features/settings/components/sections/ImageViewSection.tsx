import { Section } from "@/components/ui/Card";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { ChoiceCards } from "@/components/ui/ChoiceCards";
import { useBatchPlacement, type BatchPlacement } from "@/features/images/hooks/useBatchPlacement";
import { BatchPlacementPreview } from "@/features/images/components/viewer/BatchPlacementPreview";

const PLACEMENTS = [
  { value: "row", label: "Own row", keys: ["↓", "↑"], preview: <BatchPlacementPreview placement="row" /> },
  { value: "feed", label: "In the feed", keys: ["←", "→"], preview: <BatchPlacementPreview placement="feed" /> },
] as const;

/** How the image view looks and moves. Kept on this device and applied at
 * once. */
export function ImageViewPart() {
  const [placement, setPlacement] = useBatchPlacement();
  return (
    <SettingsPart id="image-view">
    <Section title="Batches in the filmstrip">
      <ChoiceCards<BatchPlacement>
        name="batch-placement"
        aria-label="Batches in the filmstrip"
        value={placement}
        onChange={setPlacement}
        options={PLACEMENTS}
      />
    </Section>
    </SettingsPart>
  );
}
