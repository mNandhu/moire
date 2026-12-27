import { useCallback } from "react";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { copyText } from "@/lib/clipboard";

/** Copies `text` and says so in a toast (`said`; without it only a failure
 * is told). True once it is on the clipboard. */
export function useCopy() {
  const { push } = useToast();
  return useCallback(async (text: string, said?: string): Promise<boolean> => {
    try {
      await copyText(text);
    } catch (e) {
      push(`Copy failed: ${errorText(e)}`, "error");
      return false;
    }
    if (said) push(said, "success");
    return true;
  }, [push]);
}
