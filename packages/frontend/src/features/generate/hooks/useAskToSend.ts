import { useCallback } from "react";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { ApiError } from "@/lib/api";

/** The user said no to sending the picture: nothing to report. */
export class NotSent extends Error {}

/** Queues what sends a picture to ComfyUI. One with no rating, or an adult
 * one, is refused (409) until the user says so: they are asked, and it is sent
 * again. Throws `NotSent` on a no. */
export function useAskToSend() {
  const confirm = useConfirm();
  return useCallback(async <T,>(send: (confirmed: boolean) => Promise<T>): Promise<T> => {
    try {
      return await send(false);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      if (!(await confirm({ title: "Send this image to ComfyUI?", message: e.message, confirmLabel: "Send", tone: "warning" }))) throw new NotSent();
      return send(true);
    }
  }, [confirm]);
}
