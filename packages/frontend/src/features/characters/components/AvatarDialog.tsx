import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogFooter } from "@/components/ui/Dialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { fetchImageFace } from "@/features/ai/lib/ai";
import { useThumbUrl } from "@/features/images/lib/queries";
import { usePinCover } from "@/features/characters/hooks/usePinCover";
import { cropFocus, startCrop, type Crop, type Focus } from "@/features/characters/lib/character";
import { AvatarCropper } from "./AvatarCropper";

/**
 * Make an image a character's avatar: it opens on the face Moiré finds in
 * it (or the top of the image), or on the framing it has when it is the
 * avatar already, to move and zoom before it is kept.
 */
export function AvatarDialog({
  tag,
  name,
  imageId,
  current,
  onClose,
}: {
  tag: string;
  name: string;
  imageId: string;
  /** The avatar's framing, when this image is the avatar. */
  current?: Focus | null;
  onClose: () => void;
}) {
  const { push } = useToast();
  const { pin, pending } = usePinCover("avatar");
  const src = useThumbUrl(imageId);
  // Finding the face may take the detector a moment on a new image. Asked
  // each time it opens: the face model may have arrived since.
  const { data, isError } = useQuery({
    queryKey: ["ai", "image-face", imageId],
    queryFn: ({ signal }) => fetchImageFace(imageId, signal),
  });
  const aspect = data?.aspect ?? null;
  const [crop, setCrop] = useState<Crop | null>(null);
  const shown = crop ?? (aspect ? startCrop({ face: data?.face ?? null, focus: current ?? null, aspect }) : null);

  const save = async () => {
    if (!shown) return;
    if (await pin(tag, imageId, { focus: cropFocus(shown) })) {
      push(`Avatar set for ${name}`, "success");
      onClose();
    }
  };

  return (
    <Dialog
      open
      onClose={() => pending === null && onClose()}
      title={`Avatar for ${name}`}
      className="max-w-sm"
      footer={
        <DialogFooter
          onCancel={onClose}
          onConfirm={() => void save()}
          confirmLabel="Use as avatar"
          pending={pending !== null}
          disabled={!shown || !src}
        />
      }
    >
      {isError ? (
        <p className="text-sm text-red-300">Couldn't read this image.</p>
      ) : shown && src && aspect ? (
        <AvatarCropper src={src} aspect={aspect} crop={shown} onChange={setCrop} />
      ) : (
        <Skeleton className="aspect-square w-full rounded-xl" />
      )}
    </Dialog>
  );
}
