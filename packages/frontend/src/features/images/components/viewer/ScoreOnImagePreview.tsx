import { cn } from "@/lib/cn";
import { ScoreMark } from "@/components/ui/ScoreMark";
import { useBatchPreview } from "@/features/images/lib/queries";
import { FEED_COUNT, Stage } from "./BatchPlacementPreview";
import type { ScoreOnImage } from "@/features/images/hooks/useScoreOnImage";

/** The image view with a scored image, for the setting's card: the digit in
 * the corner stays, or lands and fades on hover. */
export function ScoreOnImagePreview({ when }: { when: ScoreOnImage }) {
  const tiles = useBatchPreview(FEED_COUNT);
  return (
    <div className={cn("absolute inset-0 bg-canvas transition-opacity duration-300", tiles ? "opacity-100" : "opacity-0")}>
      {tiles && <Stage tile={tiles.batch[1]} className="top-[9%] h-[82%] w-[35%]" />}
      <span className={cn("absolute bottom-3 right-4", when === "brief" && "score-passing opacity-25")}>
        <ScoreMark score={4} className="text-[34px]" />
      </span>
    </div>
  );
}
