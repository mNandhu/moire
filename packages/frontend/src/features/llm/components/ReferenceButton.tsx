import { useNavigate } from "react-router-dom";
import { ImagePlus } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { useFeedbackReady } from "../lib/llmApi";
import type { ReferenceState } from "@/features/generate/components/AssistantProvider";

/** Opens Generate with this image attached for the prompt assistant: Write
 * new sees it (and its prompt) while writing from scratch. Only with a model
 * that can see. */
export function ReferenceButton({ imageId, className }: { imageId: string; className?: string }) {
  const navigate = useNavigate();
  const ready = useFeedbackReady();
  if (!ready) return null;
  return (
    <Tooltip bubble content="Use as reference in Generate">
      <button
        type="button"
        className={className}
        aria-label="Use as reference"
        onClick={() => navigate("/generate", { state: { reference: imageId } satisfies ReferenceState })}
      >
        <ImagePlus size={16} />
      </button>
    </Tooltip>
  );
}
