import { useEffect, useRef, useState } from "react";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { useAskCheck, useFeedback, usePendingCheck } from "@/features/llm/lib/llmApi";
import { privateOutput } from "../lib/trials";
import { verdictMessage, type Verdict } from "../lib/brief";
import type { Batch } from "../lib/generate";
import { reviewableTurn, type Turn } from "../components/conversationState";
import type { AskOptions } from "./useConversationAsk";
import type { Run, Shot } from "./useConversationRuns";

/** How long after the last verdict the comment waits, for an aspect or a why. */
export const VERDICT_SETTLE = 3000;
/** A verdict card with a menu open or its why being typed. */
const VERDICT_OPEN = '[data-verdict-card] :is(input, [aria-expanded="true"])';

/** The model's own turn on the newest batch, once the user has judged it:
 * one comment on all their verdicts. It comes by itself when every image
 * has one, or when asked before that (`start`); never without a verdict.
 * It looks at one of them (`picked`), after its Insights are in. Asked once
 * per batch; one that failed waits for the user to ask again
 * (`reviewAgain`). */
export function useAutoReview({ turns, runs, groups, batches, vision, ready, auto, number, ask, verdict, judged, pick }: {
  turns: Turn[];
  runs: Run[];
  groups: Shot[][];
  batches: (Batch | undefined)[];
  vision: boolean;
  /** Free to take a turn: shown, a model set up, nothing asked or waiting. */
  ready: boolean;
  /** Settings allow a review nobody asked for: checks on, or the latest
   * output attached to requests. Off sends no image on its own; asking for
   * the comment still does. */
  auto: boolean;
  /** The user's verdict on an output. */
  verdict: (shot: Shot) => Verdict | undefined;
  /** The verdict just given: its batch, and a count that moves with each.
   * None for verdicts from before (a reload), which start nothing. */
  judged?: { run: number; n: number };
  /** Marks the output the comment looks at. */
  pick: (shot: Shot) => void;
  number: (shot: Shot) => number;
  ask: (o: AskOptions) => Promise<boolean | null>;
}) {
  const outputsOf = (t: Turn) => (groups[runs.indexOf(t.batch!)] ?? []).map(s => s.image._id);
  const lastTurn = reviewableTurn(turns, outputsOf);
  const lastIndex = lastTurn?.batch ? runs.indexOf(lastTurn.batch) : -1;
  const lastGroup = groups[lastIndex] ?? [];
  const lastBatch = batches[lastIndex];
  const lastSettled = !!lastBatch && !["running", "paused"].includes(lastBatch.state);
  const target = lastTurn?.picked ? lastGroup.find(s => s.image._id === lastTurn.picked) : undefined;
  const rated = lastGroup.flatMap(shot => {
    const v = verdict(shot);
    return v ? [{ shot, v }] : [];
  });
  const waiting = vision && !!lastTurn && !lastTurn.picked && rated.length > 0;
  // The one to go on from: the best liked, the latest of those.
  const start = () => {
    const best = (["works", "mixed", "off"] as const).map(k => rated.filter(r => r.v.verdict === k).pop()).find(Boolean);
    if (best) pick(best.shot);
  };
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; });
  const due = waiting && auto && lastSettled && rated.length === lastGroup.length && judged?.run === lastTurn?.batch?.id;
  useEffect(() => {
    if (!due) return;
    let timer = 0;
    const fire = () => {
      if (document.querySelector(VERDICT_OPEN)) timer = window.setTimeout(fire, 1000);
      else startRef.current();
    };
    timer = window.setTimeout(fire, VERDICT_SETTLE);
    return () => window.clearTimeout(timer);
  }, [due, judged?.n]);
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
    const message = verdictMessage(rated.map(({ shot, v }) => ({ ...v, number: number(shot) })), lastGroup.length, number(review));
    const liveRun = (image: string) => lastGroup.find(shot => shot.image._id === image)?.run;
    const privateJudgment = rated.some(({ shot, v }) => v.private || privateOutput(turns, shot.image._id, liveRun));
    void ask({ message, auto: true, privateJudgment, about: { shot: review, feedback: feedback.data ?? undefined }, reviews: id })
      .then(ok => {
        // Another turn was on its way: asked again once it is done.
        if (ok === null) reviewing.current = undefined;
        else if (!ok) setFailed(key);
      });
  });

  return {
    /** Judged, with no comment asked yet: how many of how many. */
    waiting: waiting ? { rated: rated.length, of: lastGroup.length, start } : undefined,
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
