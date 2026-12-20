import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";

/** Where the review of the newest batch's picked output stands, while
 * nothing else is said: its check still to come or failed, or no answer
 * from the model yet. */
export function ConversationReview({ number, checked, checkFailed, failed, busy, recheck, reviewAgain }: {
  number: number;
  checked: boolean;
  checkFailed: string;
  failed: boolean;
  busy: boolean;
  recheck: () => void;
  reviewAgain: () => void;
}) {
  if (checked) return failed && (
    <p className="flex items-center gap-2 text-sm text-muted">
      <Sparkles size={15} className="shrink-0 text-muted" />
      No word yet on how image #{number} went
      <Button variant="ghost" size="sm" disabled={busy} onClick={reviewAgain}>Ask again</Button>
    </p>
  );
  return checkFailed ? (
    <p className="flex items-center gap-2 text-sm text-muted" role="alert">
      <Sparkles size={15} className="shrink-0 text-muted" />
      Couldn't check image #{number}
      <Button variant="ghost" size="sm" onClick={recheck}>Check again</Button>
    </p>
  ) : (
    <p className="flex items-center gap-2 text-sm text-muted" role="status" aria-label="Waiting for the check">
      <Sparkles size={15} className="shrink-0 animate-pulse text-brand-300" />
      Waiting for the check of image #{number} to say how it went
    </p>
  );
}
