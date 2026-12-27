import { Fragment, useEffect, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ChevronUp, Lock, Pencil, Play, RotateCcw, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import type { useAutoReview } from "../hooks/useAutoReview";
import type { Asking } from "../hooks/useConversationAsk";
import type { useConversationRuns } from "../hooks/useConversationRuns";
import type { CompareCard } from "../lib/compare";
import type { Thread, Turn } from "../lib/conversationState";
import { nextMessage, pendingTurn } from "../lib/conversationTurns";
import type { Batch } from "../lib/generate";
import { runAt } from "../lib/runs";
import { SentMessage } from "./ConversationAttachment";
import { ConversationBatch } from "./ConversationBatch";
import { ConversationLibrary } from "./ConversationLibrary";
import { UsedMemories } from "./ConversationMemory";
import { ConversationPattern } from "./ConversationPattern";
import { ConversationReply, EditsNote, ToolCalls } from "./ConversationReply";
import { ConversationReview, VerdictsIn } from "./ConversationReview";

/** Turns shown at a time: the latest, and as many more each time older
 * ones are asked for. */
export const TIMELINE_PAGE = 40;

type Log = ReturnType<typeof useConversationRuns>;
type BatchProps = ComponentProps<typeof ConversationBatch>;

/** A conversation's log: its turns from `from` on, with the batches, runs
 * and compare cards where they came, the open proposal, and what is on its
 * way. */
export function ConversationTimeline({
  scroller, thread, log, from, showFrom, shown, busy, vision, ready, hasPrompt, privateTurn, active, select, fix, take, takeLibrary, build, verdict, compare, compareCard, seeds,
  generate, retry, editLast, ignored, ignore, adviceOf, proposalCard, runCard, edits, review, interrupted,
}: {
  scroller: RefObject<HTMLDivElement>;
  thread: Thread;
  log: Log;
  from: number;
  showFrom: (at: number) => void;
  /** The message being answered here. */
  shown: Asking | null;
  busy: boolean;
  vision: boolean;
  ready: boolean;
  hasPrompt: boolean;
  privateTurn: boolean;
  takeLibrary?: ComponentProps<typeof ConversationLibrary>["take"];
  compareCard: (card: CompareCard) => ReactNode;
  /** Queue the recipe as it is: `warn`, worth a word first. */
  generate: { run: () => void; pending: boolean; blocked: string | null; warn?: string };
  /** Asks a turn's message again, without those memories; none while busy
   * or with no model. */
  retry?: (turn: Turn, without?: string[]) => void;
  /** Takes the last message back into the box. */
  editLast: (id: number) => void;
  /** Memories left out of the next turn (ids). */
  ignored: string[];
  ignore: (ids: string[]) => void;
  adviceOf: (turn: Turn | undefined) => ReactNode;
  proposalCard: ReactNode;
  runCard: (run: Log["auto"][number]) => ReactNode;
  /** What the user changed since the model's last turn. */
  edits: string[];
  review: ReturnType<typeof useAutoReview>;
  /** A message cut off by a reload or a close. */
  interrupted?: NonNullable<Thread["sending"]> & { retry: () => void; edit: () => void };
} & Pick<BatchProps, "active" | "select" | "fix" | "take" | "build" | "verdict" | "compare" | "seeds">) {
  const { turns, pending } = thread;
  const { runs, queries, batches, groups, shots, number, auto } = log;
  const lastTurn = turns[turns.length - 1];
  const openTurn = pendingTurn(thread);
  // The last thing said is the user's message and its answer changed
  // nothing yet: it can be taken back to edit.
  const retakable = !busy && lastTurn?.message && !lastTurn.auto && !lastTurn.batch && !lastTurn.recipe ? lastTurn.id : undefined;
  /** The output a More seeds batch is of, if loaded. */
  const seedsOf = (batch: Batch | undefined) => {
    const of = batch?.inputs.seeds?.of;
    return of ? shots.find(s => s.image._id === of) : undefined;
  };

  // The history speaks to a screen reader while an answer comes and as it
  // lands, and not for older turns shown or another conversation opened.
  const waiting = !!shown;
  const [speaks, setSpeaks] = useState<number>();
  if (waiting && speaks !== thread.id) setSpeaks(thread.id);
  useEffect(() => {
    if (waiting || speaks == null) return;
    const t = window.setTimeout(() => setSpeaks(undefined), 3000);
    return () => window.clearTimeout(t);
  }, [waiting, speaks]);

  /** One turn of the log, as shown: none before the page shown, nor the
   * one a resend is replacing. */
  function timelineTurn(turn: Turn, i: number) {
    if (i < from) return null;
    // Private turns of another device, a run of them as one row.
    if (turn.elsewhere) {
      if (i > from && turns[i - 1].elsewhere) return null;
      const end = turns.findIndex((t, j) => j > i && !t.elsewhere);
      const n = (end < 0 ? turns.length : end) - i;
      return <p key={turn.id} className="flex items-center justify-center gap-1.5 text-xs text-muted">
        <Lock size={12} className="shrink-0" />{n === 1 ? "Private turn" : `${n} private turns`}
      </p>;
    }
    if (shown?.replaces != null && shown.replaces === turn.id) return null;
    const key = turn.id ?? `at${i}`;
    if (turn.edits) return <EditsNote key={key} edits={turn.edits} />;
    const run = turn.batch;
    if (run) {
      const j = runs.indexOf(run);
      return (
        <ConversationBatch key={key} id={run.id} batch={batches[j]} loading={!!queries[j]?.isPending}
          group={groups[j] ?? []} active={active} selected={thread.selections?.[run.id]} number={number}
          vision={vision} select={select} fix={fix} take={take}
          build={build} verdict={verdict}
          compare={compare}
          seeds={seeds}
          original={seedsOf(batches[j])} />
      );
    }
    // The newest settled turn offers to render what it left in the recipe.
    // Plain replies since, to questions, left it there.
    const last = turns.slice(i + 1).every(t => t.message && !t.changes && !t.recipe && !t.batch) && !pending && (turn.recipe || (!!turn.changes?.length && !turn.dismissed));
    return (
      <div key={key} data-turn={turn.id} className="space-y-2">
        {turn.message && !turn.auto && <div className={cn("flex justify-end gap-1", turn.attachments ? "items-end" : "items-center")}>
          {retakable != null && turn.id === retakable && <Button size="iconSm" variant="ghost" aria-label="Edit message" className="shrink-0 text-muted"
            onClick={() => editLast(retakable)}><Pencil size={13} /></Button>}
          <SentMessage message={turn.message} attachments={turn.attachments} thread={thread.key!} mine={turn.private || !!turn.kept} />
        </div>}
        {!!turn.usedMemories?.length && <UsedMemories ids={turn.usedMemories} thread={thread.key!}
          ignoreNext={id => {
            if (!ignored.includes(id) && ignored.length < 100) ignore([...ignored, id]);
          }}
          ignore={retry && (!pending || turn === openTurn || turn === lastTurn)
            ? () => retry(turn, turn.usedMemories) : undefined} />}
        <ConversationReply turn={turn} advice={pending && turn === openTurn ? undefined : adviceOf(turn)}
          retry={turn.message && !turn.recipe && (!pending || (turn === lastTurn && turn !== openTurn)) && retry ? () => retry(turn) : undefined}
          library={turn.images?.length ? <ConversationLibrary ids={turn.images} take={takeLibrary} /> : undefined}
          action={last && (
            <Tooltip content={generate.blocked ?? generate.warn}>
              <Button size="sm" variant="primary" pending={generate.pending} disabled={busy || !!generate.blocked} onClick={generate.run}>
                <Play size={13} />Generate
              </Button>
            </Tooltip>
          )} />
      </div>
    );
  }

  // Before the message sent over it, as it was said; last while there is none.
  const askedOver = nextMessage(turns, openTurn?.id);

  return (
    <div ref={scroller} role="region" aria-label="Conversation history" aria-live={speaks === thread.id ? "polite" : "off"} className="h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className="space-y-4 break-words px-1 pb-4">
        {!turns.length && !shown && !auto.length && <p className="py-12 text-center text-muted">
          {hasPrompt ? "Describe a change to your current prompt." : "Describe the image you want to make."}
        </p>}
        {from > 0 && (
          <div className="flex justify-center">
            <Button size="sm" variant="ghost" className="text-muted"
              onClick={() => showFrom(Math.max(0, from - TIMELINE_PAGE))}>
              <ChevronUp size={14} />Show earlier
            </Button>
          </div>
        )}
        {from === 0 && auto.filter(a => runAt(a.ref, turns) < 0).map(runCard)}
        {askedOver != null && askedOver < from && proposalCard}
        {turns.map((turn, i) => {
          const cards = (thread.compares ?? []).filter(c => c.after === turn.id);
          const el = timelineTurn(turn, i);
          return <Fragment key={turn.id ?? `at${i}`}>{i >= from && i === askedOver && proposalCard}{el}{i >= from && auto.filter(a => runAt(a.ref, turns) === i).map(runCard)}{i >= from && cards.map(compareCard)}</Fragment>;
        })}
        {(thread.compares ?? []).filter(c => !turns.some(t => t.id === c.after)).map(compareCard)}
        {edits.length > 0 && <EditsNote edits={edits} live />}
        {review.waiting && !shown && !pending && <VerdictsIn {...review.waiting} busy={busy} />}
        {review.target && !shown && (
          <ConversationReview number={number(review.target)} checked={review.checked} checkFailed={review.checkFailed}
            readFailed={review.readFailed} refresh={review.refresh} failed={review.failed} busy={busy} recheck={review.recheck} reviewAgain={review.reviewAgain} />
        )}
        {askedOver == null && proposalCard}
        {shown && (
          <div className="space-y-2" role="group" aria-label="Waiting for the reply">
            <span className="sr-only">Waiting for the reply</span>
            {shown.message && <div className="flex justify-end"><SentMessage message={shown.message} attachments={shown.attachments} thread={thread.key!} mine={shown.private} /></div>}
            <div className="flex gap-2">
              <Sparkles size={15} className="mt-0.5 shrink-0 animate-pulse text-brand-300" />
              <div className="flex-1 space-y-2 pt-1">
                <ToolCalls calls={shown.calls} />
                {!shown.calls?.length && <Skeleton className="h-3 w-4/5" />}
              </div>
            </div>
          </div>
        )}
        {!thread.gone && <ConversationPattern key={`pattern${thread.id}`} thread={thread} quiet={busy || !!pending || privateTurn} />}
        {interrupted && (
          <div className="space-y-2">
            <div className="flex justify-end"><SentMessage message={interrupted.message} attachments={interrupted.attachments} thread={thread.key!} mine={interrupted.private} /></div>
            <div className="flex items-center justify-end gap-1 text-muted" role="group" aria-label="Interrupted message">
              <span className="mr-1">Interrupted</span>
              <Button size="sm" variant="ghost" disabled={busy || !ready}
                onClick={interrupted.retry}>
                <RotateCcw size={13} />Retry
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={interrupted.edit}><Pencil size={13} />Edit</Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
