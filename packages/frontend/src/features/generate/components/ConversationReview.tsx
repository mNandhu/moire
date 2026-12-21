import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";

/** Where the review of the newest batch's picked output stands, while
 * nothing else is said: its check still to come or failed, or no answer
 * from the model yet. */
export function ConversationReview({ number, checked, checkFailed, readFailed, failed, busy, recheck, refresh, reviewAgain }: {
  number: number;
  checked: boolean;
  checkFailed: string;
  /** The check couldn't be read (not asked of the model): refresh reads again. */
  readFailed: boolean;
  failed: boolean;
  busy: boolean;
  recheck: () => void;
  refresh: () => void;
  reviewAgain: () => void;
}) {
  if (checked) return failed && (
    <p className="flex items-center gap-2 text-sm text-muted">
      <Sparkles size={15} className="shrink-0 text-muted" />
      No review of #{number} yet
      <Button variant="ghost" size="sm" disabled={busy} onClick={reviewAgain}>Ask again</Button>
    </p>
  );
  if (readFailed) return (
    <p className="flex items-center gap-2 text-sm text-muted" role="alert">
      <Sparkles size={15} className="shrink-0 text-muted" />
      Couldn't load the check of #{number}
      <Button variant="ghost" size="sm" onClick={refresh}>Refresh</Button>
    </p>
  );
  return checkFailed ? (
    <p className="flex items-center gap-2 text-sm text-muted" role="alert">
      <Sparkles size={15} className="shrink-0 text-muted" />
      Check failed for #{number}: {checkFailed}
      <Button variant="ghost" size="sm" onClick={recheck}>Check again</Button>
    </p>
  ) : (
    <p className="flex items-center gap-2 text-sm text-muted" role="status" aria-label="Waiting for the check">
      <Sparkles size={15} className="shrink-0 animate-pulse text-brand-300" />
      Checking #{number}
    </p>
  );
}
