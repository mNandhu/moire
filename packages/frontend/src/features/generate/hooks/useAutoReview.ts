import { useEffect, useRef, useState } from "react";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { useAskCheck, useFeedback, usePendingCheck } from "@/features/llm/lib/llmApi";
import type { Batch } from "../lib/generate";
import type { Turn } from "../components/conversationState";
import type { AskOptions } from "./useConversationAsk";
import type { Run, Shot } from "./useConversationRuns";

/** When the newest batch's picked output has its Insights, the model takes
 * a turn on its own: how it came out, and what it would change. Viewing an
 * image picks nothing; a batch that ends with one image picks it. The
 * review is asked once per batch; one that failed waits for the user to
 * ask again (`reviewAgain`). */
export function useAutoReview({ turns, runs, groups, batches, vision, ready, auto, number, ask }: {
  turns: Turn[];
  runs: Run[];
  groups: Shot[][];
  batches: (Batch | undefined)[];
  vision: boolean;
  /** Free to take a turn: shown, a model set up, nothing asked or waiting. */
  ready: boolean;
  /** Settings allow a review nobody asked for: checks on, or the latest
   * output attached to requests. Off sends no image on its own; picking an
   * image ("Review this one") still reviews it. */
  auto: boolean;
  number: (shot: Shot) => number;
  ask: (o: AskOptions) => Promise<boolean | null>;
}) {
  const lastTurn = turns[turns.length - 1];
  const lastIndex = lastTurn?.batch ? runs.indexOf(lastTurn.batch) : -1;
  const lastGroup = groups[lastIndex] ?? [];
  const lastBatch = batches[lastIndex];
  const lastSettled = !!lastBatch && !["running", "paused"].includes(lastBatch.state);
  const target = lastTurn?.reviewed ? undefined : lastTurn?.picked
    ? lastGroup.find(s => s.image._id === lastTurn.picked) : auto && lastSettled && lastGroup.length === 1 ? lastGroup[0] : undefined;
  const targetId = target?.image._id ?? "";
  const checkOn = !!target && vision;
  const feedback = useFeedback(targetId, checkOn, true);
  const checked = !!feedback.data && !feedback.data.outdated;
  // The image up for review gets its check: queued on the server, which
  // waits for its thumbnail and tags and skips one already queued, so the
  // wait shown is a real one. Asked again for each outdated result.
  const pendingCheck = usePendingCheck(targetId, checkOn && !checked);
  const askCheck = useAskCheck(targetId);
  // Reading the check or its queue failed: not the model's failure, so
  // refreshing reads again and doesn't ask it.
  // The last answer was an error (a refetch in flight reads as pending again).
  const lastFailed = (q: { errorUpdatedAt: number; dataUpdatedAt: number }) => q.errorUpdatedAt > q.dataUpdatedAt;
  const readFailed = checkOn && !checked && (lastFailed(feedback) || lastFailed(pendingCheck)) && !pendingCheck.data?.pending;
  const checkFailed = pendingCheck.data?.failed || (askCheck.isError ? llmErrorText(askCheck.error) : "");
  const targetRef = useRef(targetId);
  useEffect(() => {
    if (targetRef.current === targetId) return;
    targetRef.current = targetId;
    askCheck.reset();
  });
  const checkKey = `${targetId} ${feedback.data?.at ?? ""}`;
  const checkAsked = useRef<string>(undefined);
  useEffect(() => {
    if (!checkOn || checked || !feedback.isFetched || !pendingCheck.isFetched || readFailed) return;
    if (pendingCheck.data?.pending || checkFailed || askCheck.isPending || checkAsked.current === checkKey) return;
    checkAsked.current = checkKey;
    askCheck.mutate();
  });

  const review = ready && checkOn && checked ? target : undefined;
  // Asked once per batch and image: another image of the batch is its own.
  const reviewKey = review ? `${review.run.id}:${review.image._id}` : "";
  const reviewing = useRef<string>(undefined);
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!review || reviewing.current === reviewKey) return;
    const id = review.run.id;
    const key = reviewKey;
    reviewing.current = key;
    const message = `The check of image #${number(review)} just came in. Say briefly how it turned out against the prompt, `
      + "and suggest what to change next, if anything.";
    void ask({ message, auto: true, about: { shot: review, feedback: feedback.data ?? undefined }, reviews: id })
      .then(ok => {
        // Another turn was on its way: asked again once it is done.
        if (ok === null) reviewing.current = undefined;
        else if (!ok) setFailed(key);
      });
  });

  return {
    /** The output up for review, while its check is on. */
    target: checkOn ? target : undefined,
    checked,
    /** Why its check failed, unless it is being asked again. */
    checkFailed: askCheck.isPending ? "" : checkFailed,
    recheck: () => askCheck.mutate(),
    /** Reading the check failed (not the check itself). */
    readFailed,
    refresh: () => { void feedback.refetch(); void pendingCheck.refetch(); },
    reviewing: !!review,
    /** Its review was asked and no answer came. */
    failed: !!target && failed === `${target.run.id}:${target.image._id}`,
    reviewAgain: () => {
      reviewing.current = undefined;
      setFailed(undefined);
    },
  };
}
