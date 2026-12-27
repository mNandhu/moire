import { useEffect, useState } from "react";
import type { CompareOption } from "../components/ComparePick";
import { CompareCardView } from "../components/ConversationCompare";
import { activeBranch } from "../lib/brief";
import { frameRatio, orderPair, standingObservations, trialPair, withCard, type CompareCard } from "../lib/compare";
import type { Thread } from "../lib/conversationState";
import type { Batch } from "../lib/generate";
import { randomKey } from "../lib/trials";
import type { useComparisons } from "./useComparisons";
import type { Shot } from "./useConversationRuns";
import type { ThreadPatch } from "./useThreads";

/** The compare cards in a conversation's log: opening one, what an output
 * can be compared with, and each card as it shows. */
export function useCompareCards({ thread, update, comparing, shots, batches, seeds, unavailable, label, from, showFrom, restore }: {
  thread: Thread;
  update: (patch: ThreadPatch) => void;
  comparing: ReturnType<typeof useComparisons>;
  shots: Shot[];
  batches: (Batch | undefined)[];
  seeds: Map<string, number | null>;
  /** Outputs not to be shown (ids). */
  unavailable: Set<string>;
  label: (image: string) => string | undefined;
  /** The first turn shown, and showing from an earlier one. */
  from: number;
  showFrom: (at: number) => void;
  /** Back to the baseline's recipe; none while busy. */
  restore?: () => void;
}) {
  const { turns } = thread;
  const branch = activeBranch(thread);
  // The card just opened (or found again), outlined a moment and scrolled to.
  const [flash, setFlash] = useState<string>();
  const runBatches = thread.turns.map(t => t.batch);
  /** The thread's other outputs `shot` can be compared with: the
   * branch's baseline first, then the newest. */
  function compareOptions(shot: Shot): CompareOption[] {
    const thumbs = new Map(shots.map(s => [s.image._id, s.image.thumb_url]));
    // An output of a loaded batch that isn't shown is hidden (quarantine or
    // the sensitivity filter): never offered.
    const loaded = new Set(batches.flatMap(b => b?.requests.flatMap(r => r.outputs.map(o => o.image_id)) ?? []));
    return Object.entries(thread.numbers ?? {})
      .filter(([id]) => id !== shot.image._id && !unavailable.has(id) && (thumbs.has(id) || !loaded.has(id)))
      .sort(([a, x], [b, y]) => Number(b === branch.baseline) - Number(a === branch.baseline) || y - x)
      .slice(0, 24)
      .map(([id, n]) => ({ id, n, thumb: thumbs.get(id) ?? undefined, baseline: id === branch.baseline }));
  }
  /** A compare card for `shot` and `other` on this branch, the baseline
   * first; the one already open for the pair is scrolled to instead. */
  function startCompare(shot: Shot, other: string) {
    const [first, second] = orderPair(shot.image._id, other, branch.baseline, id => thread.numbers?.[id]);
    const fresh: CompareCard = { id: randomKey(), first, second, branch: branch.id, after: turns[turns.length - 1]?.id };
    const { cards, card } = withCard(thread.compares, fresh);
    update({ compares: cards });
    // One already open on an earlier page: that page shown first.
    const at = turns.findIndex(t => t.id === card.after);
    if (at >= 0 && at < from) showFrom(at);
    setFlash(card.id);
  }
  useEffect(() => {
    if (!flash) return;
    document.getElementById(`compare-${flash}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const t = window.setTimeout(() => setFlash(undefined), 1600);
    return () => window.clearTimeout(t);
  }, [flash]);
  const closeCard = (id: string) => update(t => ({ compares: (t.compares ?? []).filter(c => c.id !== id) }));
  /** The recipe of a card's images: its batch's size, for boxes sized before they load. */
  function ratioOf(id: string) {
    const r = thread.turns.find(t => t.batch?.outputs?.includes(id))?.batch?.recipe;
    const s = shots.find(x => x.image._id === id)?.image;
    const w = s?.width ?? r?.width, h = s?.height ?? r?.height;
    return w && h ? w / h : undefined;
  }
  /** The server's id of the trial `batch` is, among those it keeps. */
  const keptTrial = (b?: { id: number; created: number }) =>
    b && comparing.kept?.trials.find(t => t.batch === b.id && (t.batch_created == null || Math.abs(t.batch_created - b.created) < 1e-3))?.id;
  /** A kept trial as "#3 → #7". */
  function trialLabel(id: string) {
    const kept = comparing.kept?.trials.find(t => t.id === id);
    const run = kept && runBatches.find(b => b?.id === kept.batch && (kept.batch_created == null || Math.abs(kept.batch_created - b.created) < 1e-3));
    if (!run?.trial) return undefined;
    const outs = (run.outputs ?? []).map(label).filter(Boolean).slice(0, 3);
    return `${label(run.trial.baseline_image) ?? "Earlier image"} → ${outs.join(", ") || "its outputs"}`;
  }
  function compareCard(card: CompareCard) {
    if (unavailable.has(card.first) || unavailable.has(card.second)) return null;
    const run = trialPair(runBatches, card.first, card.second);
    const trial = run?.trial;
    const output = trial && (trial.baseline_image === card.first ? card.second : card.first);
    const trialId = keptTrial(run);
    const thumbOf = (id: string) => shots.find(s => s.image._id === id)?.image.thumb_url ?? undefined;
    return (
      <CompareCardView key={card.id} card={card} state={comparing.state(card)} label={label} flash={flash === card.id}
        ratio={frameRatio(ratioOf(card.first), ratioOf(card.second))} thumb={thumbOf} trial={trial}
        seeds={trial && { baseline: trial.baseline.seed, output: output ? seeds.get(output) : undefined }}
        judge={j => comparing.judge(card, j)} retry={() => comparing.retry(card)} close={() => closeCard(card.id)}
        restore={trial && card.branch === branch.id && trial.baseline_image === branch.baseline ? restore : undefined}
        observations={standingObservations(comparing.kept?.observations, trialId, run, thread.comparisons)} trialLabel={trialLabel} trialId={trialId} />
    );
  }

  return { compareOptions, startCompare, compareCard };
}
