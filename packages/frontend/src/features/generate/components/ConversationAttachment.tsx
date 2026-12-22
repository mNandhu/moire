import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ImageOff, ImagePlus, X } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/lib/cn";
import { useThumbUrl } from "@/features/images/lib/queries";
import { dataUrl, pictureOf, PICTURE_TYPES, readPicture, type Attachment } from "../lib/pictures";

/** How often an image another device is still sending is looked for, and
 * how many times before it is only looked for now and then. */
const LOOK_EVERY = 5000, LOOKS = 24;

function useAttachmentUrl(thread: string, a: Attachment, mine: boolean) {
  const picture = pictureOf(a);
  const thumb = useThumbUrl("library" in a ? a.library : null);
  const { data, isError } = useQuery({
    queryKey: ["llm", "picture", thread, picture, mine], enabled: !!picture,
    queryFn: () => readPicture(thread, picture!, mine),
    staleTime: Infinity, retry: false,
    refetchInterval: q => q.state.data || mine ? false : q.state.dataUpdateCount < LOOKS ? LOOK_EVERY : 60_000,
  });
  return { url: picture ? data ? dataUrl(data) : null : thumb, gone: !!picture && (data === null || isError) };
}

function AttachedImage({ thread, attachment, mine, className }: {
  thread: string; attachment: Attachment;
  /** Of what stays on this device: only looked for here. */
  mine: boolean; className: string;
}) {
  const { url, gone } = useAttachmentUrl(thread, attachment, mine);
  if (url) return <img src={url} alt="Attached image" draggable={false} className={cn("rounded-lg object-contain", className)} />;
  return gone ? (
    <span role="img" aria-label="Attached image unavailable"
      className={cn("inline-flex aspect-square items-center justify-center rounded-lg bg-raised text-faint", className)}><ImageOff size={18} /></span>
  ) : <Skeleton className={cn("aspect-square rounded-lg", className)} />;
}

/** The user's message as sent, with the image it carried. */
export function SentMessage({ message, attachment, thread, mine = false }: {
  message: string; attachment?: Attachment; thread: string; mine?: boolean;
}) {
  const text = <p className={cn("w-fit rounded-2xl rounded-br-sm bg-raised px-4 py-2", attachment ? "max-w-full" : "max-w-[90%]")}>{message}</p>;
  if (!attachment) return text;
  return (
    <div className="flex min-w-0 max-w-[90%] flex-col items-end gap-1">
      <AttachedImage thread={thread} attachment={attachment} mine={mine} className="h-40 max-w-full" />
      {text}
    </div>
  );
}

/** The image the next message carries, with what keeps it from the model. */
export function StagedImage({ thread, attachment, block, disabled, remove }: {
  thread: string; attachment: Attachment; block: "vision" | "sharing" | null; disabled: boolean; remove: () => void;
}) {
  return (
    <div className="mb-2 flex items-center gap-3">
      <div className="relative shrink-0">
        <AttachedImage thread={thread} attachment={attachment} mine className="h-16 max-w-32" />
        <Tooltip content="Remove image" bubble className="absolute -right-2 -top-2">
          <Button type="button" aria-label="Remove image" size="iconSm" disabled={disabled} onClick={remove}
            className="h-6 w-6 rounded-full"><X size={13} /></Button>
        </Tooltip>
      </div>
      {block && <p role="alert" className="min-w-0 text-xs text-amber-300">
        {block === "vision" ? "This model can’t see images. Pick another, or remove the image."
          : <>Images aren’t shared with this provider. <Link className="underline" to="/settings?section=llm">Change</Link></>}
      </p>}
    </div>
  );
}

/** Opens the device's own picker for one image. */
export function AddImage({ add, pending, disabled }: { add: (file: File) => void; pending: boolean; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Tooltip content="Add image" bubble>
        <Button type="button" aria-label="Add image" size="iconSm" variant="ghost" pending={pending} disabled={disabled}
          onClick={() => input.current?.click()}><ImagePlus size={16} /></Button>
      </Tooltip>
      <input ref={input} type="file" accept={PICTURE_TYPES} hidden aria-label="Image file" onChange={e => {
        const file = e.target.files?.[0];
        // The same file can be picked again.
        e.target.value = "";
        if (file) add(file);
      }} />
    </>
  );
}
