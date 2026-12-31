import type { RefObject } from "react";
import type { StepItem } from "@/lib/stepList";
import { LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { imageName } from "@/features/images/lib/triageUndo";
import { useSuggested } from "../hooks/useSuggested";

/** Which image to put beside `imageId`: the likely ones a press away, any
 * other through the gallery (`onGallery`). */
export function CompareWith({ anchor, open, onClose, imageId, taken = [], list, onPick, onGallery }: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  imageId: string;
  /** Already beside it. */
  taken?: readonly string[];
  /** The images it is among. */
  list?: readonly StepItem[];
  onPick: (id: string) => void;
  onGallery: () => void;
}) {
  const suggested = useSuggested(imageId, taken, open, list);
  return (
    <Popover anchor={anchor} open={open} onClose={onClose} label="Compare with" end takeFocus className="w-[17.5rem] p-2">
      <div className="max-h-[min(24rem,60dvh)] space-y-3 overflow-y-auto">
        {suggested.map(({ label, images }) => (
          <section key={label} aria-label={label}>
            <h3 className="px-0.5 pb-1.5 text-muted">{label}</h3>
            <div className="grid grid-cols-4 gap-1.5 p-0.5">
              {images.map(({ id, thumb }) => (
                <button key={id} type="button" aria-label={`Compare with ${imageName(id)}`}
                  onClick={() => { onClose(); onPick(id); }}
                  className="aspect-[3/4] overflow-hidden rounded-lg bg-canvas outline-none ring-brand-400 transition-shadow hover:ring-2 focus-visible:ring-2">
                  <LibraryImage id={id} known={thumb} size="small" loading="lazy" className="object-cover" />
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      <Button size="sm" variant="secondary" className={suggested.length ? "mt-2 w-full" : "w-full"} onClick={() => { onClose(); onGallery(); }}>
        <LayoutGrid size={14} /> Pick in the gallery
      </Button>
    </Popover>
  );
}
