import { Ban, Layers, Palette, Puzzle, Sparkles, UserRound, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";

/** The parts of the column before the prompt, each with an icon and a colour
 * of its own: in its heading, washed over the section's top (`.part-sections`
 * in index.css), and in the strip the column folds to. */
export type PartKey = "style" | "prefix" | "character" | "loras" | "embeddings" | "negative";
const MARKS: Record<PartKey, { Icon: LucideIcon; tone: string }> = {
  style: { Icon: Palette, tone: "text-yellow-300" },
  prefix: { Icon: Sparkles, tone: "text-emerald-300" },
  character: { Icon: UserRound, tone: "text-sky-300" },
  loras: { Icon: Layers, tone: "text-orange-300" },
  embeddings: { Icon: Puzzle, tone: "text-brand-300" },
  negative: { Icon: Ban, tone: "text-rose-300" },
};

export function PartMark({ part, size = 14, plain }: { part: PartKey; size?: number; /** In the text's own colour. */ plain?: boolean }) {
  const { Icon, tone } = MARKS[part];
  return <Icon size={size} aria-hidden data-part={part} className={cn("shrink-0", !plain && tone)} />;
}
