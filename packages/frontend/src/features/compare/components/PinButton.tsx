import { Pin, PinOff } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { usePinned, type Pinned } from "../lib/pin";

/** Pins an image, or takes the pin off it. */
export function PinButton({ image, hint = "", className, size = 16 }: {
  image: Pinned;
  /** Its key, in the tooltip: " (P)". */
  hint?: string;
  className?: string;
  size?: number;
}) {
  const [pin, setPin] = usePinned();
  const on = pin?.id === image.id;
  const Icon = on ? PinOff : Pin;
  const name = on ? "Unpin" : "Keep on screen";
  return (
    <Tooltip bubble content={name + hint}>
      <button type="button" aria-label={name} aria-pressed={on} className={className} onClick={() => setPin(on ? null : image)}>
        <Icon size={size} />
      </button>
    </Tooltip>
  );
}
