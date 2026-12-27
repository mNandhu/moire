import { llmKeys } from "@/features/llm/lib/llmKeys";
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

/** How often an image another device is still sending is looked for, then
 * less often, and how many times in all: one that never came is looked for
 * again only when the window is back or the image is shown anew. */
const LOOK_EVERY = 5000, LOOKS = 24, LATER = 60_000, LAST_LOOK = LOOKS + 30;

/** An attached image's address: null until it is here, or once `gone`. */
export function useAttachmentUrl(thread: string, a: Attachment, mine: boolean) {
  const picture = pictureOf(a);
  const thumb = useThumbUrl("library" in a ? a.library : null);
  const { data, isError } = useQuery({
    queryKey: llmKeys.picture(thread, picture, mine), enabled: !!picture,
    queryFn: () => readPicture(thread, picture!, mine),
    staleTime: Infinity, retry: false,
    refetchInterval: q => {
      const looks = q.state.dataUpdateCount + q.state.errorUpdateCount;
      return q.state.data || mine || looks >= LAST_LOOK ? false : looks < LOOKS ? LOOK_EVERY : LATER;
    },
    refetchOnWindowFocus: q => !q.state.data && !mine && "always",
  });
  return { url: picture ? data ? dataUrl(data) : null : thumb, gone: !!picture && (data === null || isError) };
}

export function AttachedImage({ thread, attachment, mine, gone: hidden, className, alt = "Attached image" }: {
  thread: string; attachment: Attachment;
  /** Not to be shown any more. */
  gone?: boolean;
  /** Of what stays on this device: only looked for here. */
  mine: boolean; className: string; alt?: string;
}) {
  const { url, gone } = useAttachmentUrl(thread, attachment, mine);
  if (url && !hidden) return <img src={url} alt={alt} draggable={false} className={cn("rounded-lg object-contain", className)} />;
  return gone || hidden ? (
    <span role="img" aria-label={`${alt} unavailable`}
      className={cn("inline-flex aspect-square items-center justify-center rounded-lg bg-raised text-faint", className)}><ImageOff size={18} /></span>
  ) : <Skeleton className={cn("aspect-square rounded-lg", className)} />;
}

const keyOf = (a: Attachment) => "picture" in a ? a.picture : a.library;

/** The user's message as sent, with the images it carried. */
export function SentMessage({ message, attachments, thread, mine = false }: {
  message: string; attachments?: Attachment[]; thread: string; mine?: boolean;
}) {
  const text = <p className={cn("w-fit rounded-2xl rounded-br-sm bg-raised px-4 py-2", attachments ? "max-w-full" : "max-w-[90%]")}>{message}</p>;
  if (!attachments) return text;
  return (
    <div className="flex min-w-0 max-w-[90%] flex-col items-end gap-1">
      <div className="flex max-w-full flex-wrap justify-end gap-1.5">
        {attachments.map(a => <AttachedImage key={keyOf(a)} thread={thread} attachment={a} mine={mine}
          className={cn("max-w-full", attachments.length === 1 ? "h-40" : "h-28")} />)}
      </div>
      {text}
    </div>
  );
}

/** The images the next message carries, with what keeps them from the model. */
export function StagedImages({ thread, attachments, block, disabled, remove }: {
  thread: string; attachments: Attachment[]; block: "vision" | "sharing" | null; disabled: boolean; remove: (a: Attachment) => void;
}) {
  const many = attachments.length > 1;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-3">
      {attachments.map((a, i) => (
        <div key={keyOf(a)} className="relative shrink-0">
          <AttachedImage thread={thread} attachment={a} mine className="h-16 max-w-32" />
          <Tooltip content="Remove image" bubble className="absolute -right-2 -top-2">
            <Button type="button" aria-label={many ? `Remove image ${i + 1}` : "Remove image"} size="iconSm" disabled={disabled} onClick={() => remove(a)}
              className="h-6 w-6 rounded-full"><X size={13} /></Button>
          </Tooltip>
        </div>
      ))}
      {block && <p role="alert" className="min-w-0 text-xs text-amber-300">
        {block === "vision" ? "This model can’t see images. Pick another, or remove them."
          : <>Images aren’t shared with this provider. <Link className="underline" to="/settings?section=llm">Change</Link></>}
      </p>}
    </div>
  );
}

/** Opens the device's own picker for images. */
export function AddImage({ add, pending, disabled }: { add: (files: File[]) => void; pending: boolean; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Tooltip content="Add images" bubble>
        <Button type="button" aria-label="Add images" size="iconSm" variant="ghost" pending={pending} disabled={disabled}
          onClick={() => input.current?.click()}><ImagePlus size={16} /></Button>
      </Tooltip>
      <input ref={input} type="file" accept={PICTURE_TYPES} multiple hidden aria-label="Image file" onChange={e => {
        const files = Array.from(e.target.files ?? []);
        // The same file can be picked again.
        e.target.value = "";
        if (files.length) add(files);
      }} />
    </>
  );
}
