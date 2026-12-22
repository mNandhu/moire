import { useState, type DragEvent } from "react";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import type { Thread } from "../components/conversationState";
import { givenImage, keepPicture, preparePicture, type Given } from "../lib/pictures";
import type { ThreadPatch } from "./useThreads";

/** Whether a drag may hold an image: what is in it is only told on drop. */
const mayHold = (e: DragEvent) => ["Files", "text/uri-list"].some(t => e.dataTransfer.types.includes(t));

/** Adds an image to the message being typed on `thread`: pasted, dropped on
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
    if ("library" in given) return updateThread(thread.id, { staged: given });
    setPending(true);
    try {
      const { id, data } = await preparePicture(given.file);
      // Held here before anything names it.
      const kept = await keepPicture(thread.key!, id, data);
      updateThread(thread.id, { staged: { picture: id } });
      if (!kept) setError("Browser storage unavailable. The image is only in memory.");
      else if (given.more) setError("A message takes one image: the first was added.");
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
