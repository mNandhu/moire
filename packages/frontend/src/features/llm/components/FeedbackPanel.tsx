import { Locations, type SpotOf } from "./Locations";
import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, Eye, History, Loader2, RotateCcw, ScanSearch, Shuffle, Unplug } from "lucide-react";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useToast } from "@/components/ui/Toasts";
import { useStartRemix } from "@/features/generate/components/Remix";
import { applyFixes, type Fix } from "../lib/corrections";
import { feedbackCounts, modelName, PART_IDS, seenTags, shortModel, verdicts, type PartId } from "../lib/feedback";
import { FIX_OP } from "../lib/fixOps";
import { formatTag } from "@/features/tags/lib/tags";
import { TabActions, TAB_ACTION } from "@/features/images/components/viewer/TabActions";
import { useCheck, useConnectLlm, useFeedback, useFeedbackReady, useLlmStatus, type Feedback } from "../lib/llmApi";

/** The adherence bar's parts, in reading order (`PART_IDS`). */
const PARTS: { id: PartId; label: string; color: string }[] = [
  { id: "tagger", label: "seen by the tagger", color: "bg-brand-400" },
  { id: "llm", label: "tagger missed", color: "bg-emerald-400" },
  { id: "partial", label: "partly there", color: "bg-sky-400" },
  { id: "absent", label: "missing", color: "bg-amber-400" },
];

const LIST = "overflow-hidden divide-y divide-line/60 rounded-lg border border-line/70 bg-raised/20";
const NOT_TAGGABLE = "Not a tag the tagger knows, so it can never see it";

/** The bar's parts, each as wide as its count. */
function Bar({ c, className }: { c: Record<PartId, number>; className: string }) {
  return (
    <div className={cn("flex overflow-hidden rounded-full", className)} aria-hidden="true">
      {PARTS.map((p) => (c[p.id] ? <div key={p.id} className={p.color} style={{ flexGrow: c[p.id] }} /> : null))}
    </div>
  );
}

/** What each colour of the bar counts. */
function Legend({ c, model, className }: { c: Record<PartId, number>; model: string; className?: string }) {
  return (
    <>
      {PARTS.map((p) =>
        c[p.id] ? (
          <span key={p.id} className={cn("items-center gap-1.5", className)}>
            <span className={cn("h-2 w-2 rounded-full", p.color)} />
            <span className="tabular-nums text-neutral-200">{c[p.id]}</span>
            {p.id === "llm" ? `found by ${model}` : p.label}
          </span>
        ) : null,
      )}
    </>
  );
}

const sum = (c: Record<PartId, number>) => PART_IDS.reduce((a, id) => a + c[id], 0);

/** The prompted tags there was no telling about, named on hover; `more`:
 * beside a count of the rest. */
function NotJudged({ fb, more = false }: { fb: Feedback; more?: boolean }) {
  if (!fb.unchecked.length) return null;
  return (
    <Tooltip
      bubble
      side="up"
      className="inline-flex"
      content={<div className="max-w-64 text-xs">{fb.unchecked.map(formatTag).join(", ")}</div>}
    >
      <span className="text-xs tabular-nums text-faint">{`${more ? "+" : ""}${fb.unchecked.length} not judged`}</span>
    </Tooltip>
  );
}

/** How much of the prompt made it into the image: the tagger's own matches
 * plus what the LLM found it missed. */
function Adherence({ fb, model }: { fb: Feedback; model: string }) {
  const c = feedbackCounts(fb);
  const total = sum(c);
  if (!total) return <NotJudged fb={fb} />;
  return (
    <div className="space-y-2">
      <div className="text-sm text-neutral-200">
        <span className="text-2xl font-semibold tabular-nums text-neutral-50">{c.tagger + c.llm}</span>
        <span className="text-muted"> of {total} prompted tags made it in</span>
      </div>
      <Bar c={c} className="h-2 gap-0.5" />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        <Legend c={c} model={model} className="inline-flex" />
        <NotJudged fb={fb} more />
      </div>
    </div>
  );
}

/** The adherence count, small: a thin bar and one line, the legend on hover. */
function MiniMeter({ fb, model }: { fb: Feedback; model: string }) {
  const c = feedbackCounts(fb);
  const total = sum(c);
  if (!total) return <NotJudged fb={fb} />;
  return (
    <div className="space-y-1">
    <Tooltip side="up" className="block" content={<div className="space-y-0.5 text-xs"><Legend c={c} model={model} className="flex" /></div>}>
      <div className="space-y-1.5">
        <Bar c={c} className="h-1 gap-px" />
        <div className="text-xs text-muted">
          <span className="tabular-nums text-neutral-200">{c.tagger + c.llm}</span> of{" "}
          <span className="tabular-nums">{total}</span> prompted tags made it in
        </div>
      </div>
    </Tooltip>
    <NotJudged fb={fb} more />
    </div>
  );
}

function Heading({ title, dot, count }: { title: React.ReactNode; dot?: string; count?: number }) {
  return (
    <>
      {dot && <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />}
      {title}
      {count != null && <span className="tabular-nums text-faint">{count}</span>}
    </>
  );
}

function Section({ title, dot, count, children }: { title: React.ReactNode; dot?: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-faint">
        <Heading title={title} dot={dot} count={count} />
      </h3>
      <div className={LIST}>{children}</div>
    </section>
  );
}

/** A folded section, for what is fine. */
function Fold({ title, dot, count, open, children }: { open?: boolean; title: string; dot: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <details open={open} className="group space-y-1.5">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-faint hover:text-neutral-200">
        <Heading title={title} dot={dot} count={count} />
        <ChevronDown size={11} className="transition-transform group-open:rotate-180" />
      </summary>
      {children}
    </details>
  );
}

/** One finding: what (a tag) on the left, the model's note beside it. With
 * a place in the image, the whole row points at it. */
function Row({ what, note, dotted, tip, spot }: { what: React.ReactNode; note: string; dotted?: boolean; tip?: string; spot: ReturnType<SpotOf> }) {
  const look = cn("max-w-full truncate transition-colors", spot?.active ? spot.color : "text-neutral-100",
    dotted && "underline decoration-dotted decoration-line-strong underline-offset-4");
  const name = spot ? <button {...spot.button} className={cn(look, "text-left focus-visible:outline-none")}>{what}</button> : <span className={look}>{what}</span>;
  return (
    <div {...spot?.row} className={cn("grid grid-cols-[minmax(0,9.5rem)_1fr_auto] items-center gap-3 px-3 py-1.5 text-sm transition-colors",
      spot && "cursor-pointer [@media(pointer:coarse)]:min-h-10", spot?.active && spot.tint.off)}>
      {tip ? (
        <Tooltip bubble side="up" className="min-w-0 truncate" content={<div className="text-xs">{tip}</div>}>
          {name}
        </Tooltip>
      ) : (
        <span className="min-w-0 truncate">{name}</span>
      )}
      <span className="text-muted">{note}</span>
      {/* Where nothing can hover, always there: it says the row can be tapped. */}
      {spot && <Eye size={13} aria-hidden className={cn("transition-opacity", spot.active ? spot.color : "text-faint opacity-0 [@media(hover:none)]:opacity-100")} />}
    </div>
  );
}

type Missed = Feedback["missed"];

/** A verdict's tags, each with the model's note. `blind`: marks the ones
 * the tagger can't know (what it missed). */
const MissedRows = ({ missed, blind, spot }: { missed: Missed; blind?: boolean; spot: SpotOf }) =>
  missed.map((m) => {
    const unknown = blind && !m.taggable;
    return <Row key={m.tag} spot={spot(m.regions)} what={formatTag(m.tag)} note={m.note} dotted={unknown} tip={unknown ? NOT_TAGGABLE : undefined} />;
  });

/** What needs a look: each verdict that has tags, and what wasn't asked for. */
function Findings({ fb, absent, partial, removals, spot }: { spot: SpotOf; fb: Feedback; absent: Missed; partial: Missed; removals: Missed }) {
  return (
    <>
      {absent.length > 0 && (
        <Section title="Missing" dot="bg-amber-400" count={absent.length}><MissedRows missed={absent} spot={spot} /></Section>
      )}
      {partial.length > 0 && (
        <Section title="Partly there" dot="bg-sky-400" count={partial.length}><MissedRows missed={partial} spot={spot} /></Section>
      )}
      {fb.unwanted.length > 0 && (
        <Section title="Not asked for" dot="bg-rose-400" count={fb.unwanted.length}>
          {fb.unwanted.map((u, i) => <Row key={i} spot={spot(u.regions)} what={u.what} note={u.note} />)}
        </Section>
      )}
      {removals.length > 0 && (
        <Section title="Suggested removal" count={removals.length}><MissedRows missed={removals} spot={spot} /></Section>
      )}
    </>
  );
}

/** What the tagger missed and what it saw itself, folded. */
function Folds({ fb, found, spot }: { fb: Feedback; found: Missed; spot: SpotOf }) {
  const seen = seenTags(fb);
  return (
    <>
      <Fold title="Tagger missed" dot="bg-emerald-400" count={found.length} open={found.some((m) => spot(m.regions))}>
        <div className={LIST}><MissedRows missed={found} blind spot={spot} /></div>
      </Fold>
      <Fold title="Seen by the tagger" dot="bg-brand-400" count={seen.length}>
        <p className={cn(LIST, "px-3 py-1.5 text-sm leading-relaxed text-neutral-100")}>{seen.map(formatTag).join(", ")}</p>
      </Fold>
      <div className="text-2xs text-faint">
        {modelName(fb.model)} · {fb.secs}s
      </div>
    </>
  );
}

/** The model's prompt fixes, each to tick for a remix that tries them. Keyed
 * by the check: a new one starts with every fix ticked. */
function TryFixes({ fixes, onRemix }: { fixes: Fix[]; onRemix?: (fixes: Fix[]) => void }) {
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const picked = fixes.filter((_, i) => !off.has(i));
  return (
    <div className="space-y-2">
      <Section title="Try in the prompt" count={fixes.length}>
        {fixes.map((f, i) => {
          const { Icon, label } = FIX_OP[f.op];
          return (
            <div key={i} className="grid grid-cols-[minmax(0,9.5rem)_1fr] gap-3 px-3 py-1.5 text-sm">
              <span className="flex min-w-0 items-center gap-1.5">
                {onRemix && (
                  <Checkbox
                    checked={!off.has(i)}
                    onChange={(on) =>
                      setOff((old) => {
                        const next = new Set(old);
                        if (on) next.delete(i);
                        else next.add(i);
                        return next;
                      })
                    }
                    aria-label={`Try ${formatTag(f.tag)}`}
                  />
                )}
                <Tooltip bubble side="up" content={<div className="text-xs">{label}</div>}>
                  <span role="img" className={f.op === "remove" ? "text-red-300" : "text-brand-300"} aria-label={label}>
                    <Icon size={12} />
                  </span>
                </Tooltip>
                <span className={cn("truncate", f.status === "library" ? "text-amber-200" : "text-neutral-100")}>
                  {formatTag(f.tag)}
                </span>
                {f.where === "negative" && (
                  <span className="shrink-0 rounded bg-red-950/60 px-1 text-2xs text-red-300">negative</span>
                )}
              </span>
              <span className="text-muted">{f.why}</span>
            </div>
          );
        })}
      </Section>
      {onRemix && (
        <Button size="sm" variant="primary" disabled={!picked.length} onClick={() => onRemix(picked)}>
          <Shuffle size={13} /> {picked.length === 1 ? "Remix with 1 fix" : `Remix with ${picked.length} fixes`}
        </Button>
      )}
    </div>
  );
}

/** The tab's results: one line saying what needs a look, then each verdict
 * and the fixes to try; the adherence count small at the foot, what the
 * tagger missed folded. */
function VerdictsFirst({ fb, model, onRemix, spot }: { fb: Feedback; model: string; spot: SpotOf; onRemix?: (fixes: Fix[]) => void }) {
  const { absent, partial, found, removals } = verdicts(fb);
  const parts = [
    absent.length && `${absent.length} missing`,
    partial.length && `${partial.length} partly there`,
    fb.unwanted.length && `${fb.unwanted.length} not asked for`,
  ].filter(Boolean);
  // With nothing judged there is nothing to be pleased about.
  const judged = !fb.unchecked.length || sum(feedbackCounts(fb)) > 0;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        {parts.length ? (
          <div className="flex items-center gap-2 text-lg font-semibold text-neutral-50">
            <AlertCircle size={18} className="shrink-0 text-amber-300" />
            {parts.join(" · ")}
          </div>
        ) : judged && (
          <div className="flex items-center gap-2 text-lg font-semibold text-emerald-100">
            <CheckCircle2 size={18} className="shrink-0 text-emerald-400" />
            Everything asked for is there
          </div>
        )}
        {fb.summary && <p className="text-sm leading-relaxed text-muted">{fb.summary}</p>}
      </div>
      <Findings fb={fb} absent={absent} partial={partial} removals={removals} spot={spot} />
      {fb.fixes.length > 0 && <TryFixes key={fb.at} fixes={fb.fixes} onRemix={onRemix} />}
      <MiniMeter fb={fb} model={model} />
      <Folds fb={fb} found={found} spot={spot} />
    </div>
  );
}

export function Results({
  fb,
  inline = false,
  onRemix,
  spot = () => null,
}: {
  fb: Feedback;
  inline?: boolean;
  /** Remixes the image with the fixes picked; none: the fixes are a list. */
  onRemix?: (fixes: Fix[]) => void;
  /** Shows where a finding is in the image. */
  spot?: SpotOf;
}) {
  const model = shortModel(fb.model);
  // The tab leads with the verdicts; under a Generate output, the count.
  if (!inline) return <VerdictsFirst fb={fb} model={model} onRemix={onRemix} spot={spot} />;
  const { absent, partial, found, removals } = verdicts(fb);
  return (
    <div className="space-y-5">
      <Adherence fb={fb} model={model} />
      <Findings fb={fb} absent={absent} partial={partial} removals={removals} spot={spot} />
      <Folds fb={fb} found={found} spot={spot} />
    </div>
  );
}

/** A check of the image as it was: still shown, with a way to check it as
 * it is now. */
function Outdated({ onCheck }: { onCheck?: () => void }) {
  return (
    <div role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-200">
      <Tooltip bubble content={<span className="text-xs">The image, its prompt or its AI tags changed since</span>}>
        <span className="inline-flex items-center gap-1.5"><History size={13} /> Outdated check</span>
      </Tooltip>
      {onCheck && <Button size="sm" variant="ghost" className="ml-auto" onClick={onCheck}>Check now</Button>}
    </div>
  );
}

/** Stands in for the results while the model looks: same shape. */
function Pending() {
  return (
    <div className="space-y-5 [&_div]:animate-pulse" aria-busy="true" aria-label="Checking the image">
      <div className="space-y-2 !animate-none">
        <p aria-hidden className="flex h-7 items-center gap-2 text-sm text-neutral-200"><Loader2 size={15} className="animate-spin text-brand-300" />Checking the image</p>
        <div className="h-2 rounded-full bg-raised" />
      </div>
      <div className="h-10 rounded bg-raised/70" />
      {[0, 1].map((i) => (
        <div key={i} className="space-y-1.5">
          <div className="h-3 w-24 rounded bg-raised/70" />
          <div className="h-24 rounded-lg bg-raised/40" />
        </div>
      ))}
    </div>
  );
}

/** The tab before the image has a check: the button that starts one, over
 * why the last one failed; or, the model unreachable, a way to try it. */
function NoCheck({ error, start }: { error?: string; start: () => void }) {
  const ready = useFeedbackReady();
  const connect = useConnectLlm();
  // Kept short: on a phone the lowered sheet shows this much of the tab.
  return (
    <div className="flex animate-fade-in flex-col items-center gap-3 px-2 py-5 text-center text-sm">
      {ready ? error ? (
        <>
          <p className="max-w-full break-words text-red-300" role="alert">{error}</p>
          <Button size="sm" variant="primary" onClick={start}><RotateCcw size={13} /> Try again</Button>
        </>
      ) : (
        <>
          <p className="text-muted">Not checked yet</p>
          <Button variant="primary" onClick={start}><ScanSearch size={15} /> Check image</Button>
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-muted"><Unplug size={15} /> The model isn't answering</p>
          <Button size="sm" pending={connect.isPending} onClick={() => connect.mutate(null)}><RotateCcw size={13} /> Retry</Button>
        </>
      )}
    </div>
  );
}

/**
 * The image view's AI Insights tab: the LLM looks at the image next to its
 * prompt and the tagger's tags. Only its button starts a check; Generate's
 * outputs are checked in the background when that setting is on. The answer
 * is kept for the image, and readable while the model isn't.
 */
export function FeedbackPanel({ imageId, preview }: { imageId: string; preview?: boolean }) {
  const ready = useFeedbackReady();
  const { data: status } = useLlmStatus();
  const { data: fb, isError } = useFeedback(imageId, !!status?.configured);
  const { start, busy, error, failed } = useCheck(imageId, ready);
  const startRemix = useStartRemix(imageId);
  const toast = useToast();
  // The user picks which fixes to try and queues the remix themselves.
  const remix =
    startRemix &&
    ((fixes: Fix[]) => {
      let skipped: Fix[] = [];
      void startRemix((form) => {
        const out = applyFixes(form, fixes);
        skipped = out.skipped;
        return out.form;
      }).then(() => {
        if (skipped.length) toast.push(`Not in this prompt to change: ${skipped.map((f) => formatTag(f.tag)).join(", ")}`);
      });
    });
  const results = useRef<HTMLDivElement>(null);
  const [asked, setAsked] = useState(false);
  if (busy && !asked) setAsked(true);
  const done = asked && !busy && !!fb && !error && !failed;
  // The button that asked is gone: on to what came of it.
  useEffect(() => {
    if (done && document.activeElement === document.body) results.current?.focus({ preventScroll: true });
  }, [done]);
  const said = <p role="status" className="sr-only">{busy ? "Checking the image" : done ? "Checked" : ""}</p>;
  if (busy) return <>{said}<Pending /></>;
  // Not known yet whether there is one: no button to flash by.
  if (fb === undefined && !isError) return said;
  if (!fb) return <>{said}<NoCheck error={error ? errorText(error) : failed} start={start} /></>;
  return (
    <>
      {said}
      {ready && (
        <TabActions>
          <Tooltip content="Check again" bubble>
            <button type="button" onClick={start} className={TAB_ACTION} aria-label="Check again">
              <RotateCcw size={15} />
            </button>
          </Tooltip>
        </TabActions>
      )}
      {error && <div className="mb-3 text-xs text-red-300">{errorText(error)}</div>}
      {fb.outdated && <Outdated onCheck={ready ? start : undefined} />}
      <div ref={results} tabIndex={-1} role="group" aria-label="Insights" className="outline-none focus-visible:shadow-none focus-visible:ring-0">
      <Locations key={fb.at} fb={fb} viewer preview={preview ?? false}>{(_, spot) => <Results fb={fb} onRemix={remix ?? undefined} spot={spot} />}</Locations>
      </div>
    </>
  );
}
