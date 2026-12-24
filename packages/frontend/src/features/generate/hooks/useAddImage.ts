import { useState, type DragEvent } from "react";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import type { Thread } from "../components/conversationState";
import { givenImage, keepPicture, MAX_ATTACHED, preparePicture, sameAttachment, type Attachment, type Given } from "../lib/pictures";
import type { ThreadPatch } from "./useThreads";

/** Whether a drag may hold an image: what is in it is only told on drop. */
const mayHold = (e: DragEvent) => ["Files", "text/uri-list"].some(t => e.dataTransfer.types.includes(t));

/** Adds images to the message being typed on `thread`: pasted, dropped on
 * what gets `drop`, or picked. What is typed is never touched. `off`: no
 * message can be worked on now. */
export function useAddImage({ thread, updateThread, setError, off }: {
  thread: Thread; updateThread: (id: number, patch: ThreadPatch) => void; setError: (error: string) => void; off: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [over, setOver] = useState(false);

  async function add(given: Given) {
    if (off || pending) return;
    if (given === "unreadable") return setError("That page only gave a link to the image. Save or copy the image itself.");
    setError("");
    const stage = (a: Attachment) => updateThread(thread.id, t => {
      const staged = t.staged ?? [];
      return staged.length >= MAX_ATTACHED || staged.some(x => sameAttachment(x, a)) ? {} : { staged: [...staged, a] };
    });
    const room = MAX_ATTACHED - (thread.staged?.length ?? 0);
    const full = `A message takes up to ${MAX_ATTACHED} images.`;
    if (room < 1) return setError(full);
    if ("library" in given) return stage(given);
    setPending(true);
    try {
      for (const file of given.files.slice(0, room)) {
        const { id, data } = await preparePicture(file);
        // Held here before anything names it.
        const kept = await keepPicture(thread.key!, id, data);
        stage({ picture: id });
        if (!kept) setError("Browser storage unavailable. The image is only in memory.");
      }
      if (given.files.length > room) setError(`${full} The first ${room} were added.`);
    } catch (e) {
      setError(llmErrorText(e));
    } finally {
      setPending(false);
    }
  }

  const drop = {
    onDragOver: (e: DragEvent) => {
      if (!mayHold(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = off || pending ? "none" : "copy";
      setOver(!off && !pending);
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
    onDrop: (e: DragEvent) => {
      setOver(false);
      if (!mayHold(e)) return;
      // Else the browser would open the file, or follow the link.
      e.preventDefault();
      void add(givenImage(e.dataTransfer) ?? "unreadable");
    },
  };
  return { add: (given: Given) => void add(given), pending, over, drop };
}
