import { Section } from "@/components/ui/Card";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { ChoiceCards } from "@/components/ui/ChoiceCards";
import { useBatchPlacement, type BatchPlacement } from "@/features/images/hooks/useBatchPlacement";
import { useScoreOnImage, type ScoreOnImage } from "@/features/images/hooks/useScoreOnImage";
import { ScoreOnImagePreview } from "@/features/images/components/viewer/ScoreOnImagePreview";
import { BatchPlacementPreview } from "@/features/images/components/viewer/BatchPlacementPreview";

const PLACEMENTS = [
  { value: "row", label: "Own row", keys: ["↓", "↑"], preview: <BatchPlacementPreview placement="row" /> },
  { value: "feed", label: "In the feed", keys: ["←", "→"], preview: <BatchPlacementPreview placement="feed" /> },
] as const;

const SCORES = [
  { value: "always", label: "Always", preview: <ScoreOnImagePreview when="always" /> },
  { value: "brief", label: "Briefly, when it's set", preview: <ScoreOnImagePreview when="brief" /> },
] as const;

/** How the image view looks and moves. Kept on this device and applied at
 * once. */
export function ImageViewPart() {
  const [placement, setPlacement] = useBatchPlacement();
  const [score, setScore] = useScoreOnImage();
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
    <Section title="Score on the image">
      <ChoiceCards<ScoreOnImage>
        name="score-on-image"
        aria-label="Score on the image"
        value={score}
        onChange={setScore}
        options={SCORES}
      />
    </Section>
    </SettingsPart>
  );
}
