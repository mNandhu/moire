import React, { useState } from "react";
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, ChevronDown, History, Minus, Plus, RotateCcw, Shuffle } from "lucide-react";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Tooltip } from "@/components/ui/Tooltip";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useToast } from "@/components/ui/Toasts";
import { useStartRemix } from "@/features/generate/components/Remix";
import { applyFixes, type Fix } from "../lib/corrections";
import { formatTag } from "@/features/tags/lib/tags";
import { TabActions, TAB_ACTION } from "@/features/images/components/viewer/TabActions";
import { useFeedback, useFeedbackReady, useFeedbackRun, type Feedback } from "../lib/llmApi";
import { useVariant, VariantChip, type Variant } from "./Prototype";

/** The adherence bar's parts, in reading order. */
const PARTS = [
  { id: "tagger", label: "seen by the tagger", bar: "bg-brand-400", dot: "bg-brand-400" },
  { id: "llm", label: "tagger missed", bar: "bg-emerald-400", dot: "bg-emerald-400" },
  { id: "partial", label: "partly there", bar: "bg-sky-400", dot: "bg-sky-400" },
  { id: "absent", label: "missing", bar: "bg-amber-400", dot: "bg-amber-400" },
] as const;

/** Contradictory tags marked for removal are not unmet goals. */
export function suggestedRemoval(fb: Feedback, tag: string) {
  return fb.fixes.some((f) => f.where === "positive" && f.op === "remove" && f.tag === tag);
}

// Style and mood words (cinematic, chiaroscuro) the LLM leaves unjudged stay
// out of the count: nothing in a picture says yes or no to them.
function counts(fb: Feedback): Record<(typeof PARTS)[number]["id"], number> {
  const by = (v: string) => fb.missed.filter((m) => m.verdict === v && !suggestedRemoval(fb, m.tag)).length;
  return {
    tagger: fb.matched.filter((t) => !suggestedRemoval(fb, t)).length,
    llm: by("tagger_missed"),
    partial: by("partial"),
    absent: by("absent"),
  };
}

/** How much of the prompt made it into the image: the tagger's own matches
 * plus what the LLM found it missed. */
function Adherence({ fb, model }: { fb: Feedback; model: string }) {
  const c = counts(fb);
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const inImage = c.tagger + c.llm;
  if (!total) return null;
  return (
    <div className="space-y-2">
      <div className="text-sm text-neutral-200">
        <span className="text-2xl font-semibold tabular-nums text-neutral-50">{inImage}</span>
        <span className="text-muted"> of {total} prompted tags made it in</span>
      </div>
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
        {PARTS.map((p) => (c[p.id] ? <div key={p.id} className={p.bar} style={{ flexGrow: c[p.id] }} /> : null))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
        {PARTS.map((p) =>
          c[p.id] ? (
            <span key={p.id} className="inline-flex items-center gap-1.5">
              <span className={cn("h-2 w-2 rounded-full", p.dot)} />
              <span className="tabular-nums text-neutral-200">{c[p.id]}</span>
              {p.id === "llm" ? `found by ${model}` : p.label}
            </span>
          ) : null,
        )}
        {fb.unchecked.length > 0 && (
          <Tooltip
            bubble
            side="up"
            className="inline-flex"
            content={<div className="max-w-64 text-xs">{fb.unchecked.map(formatTag).join(", ")}</div>}
          >
            <span className="tabular-nums text-faint">+{fb.unchecked.length} style words</span>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

function Section({ title, dot, count, children }: { title: React.ReactNode; dot?: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="flex items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-faint">
        {dot && <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />}
        {title}
        {count != null && <span className="tabular-nums text-line-strong">{count}</span>}
      </h3>
      <div className="divide-y divide-line/60 rounded-lg border border-line/70 bg-raised/20">{children}</div>
    </section>
  );
}

/** One finding: what (a tag) on the left, the model's note beside it. */
function Row({ what, note, dotted, tip }: { what: React.ReactNode; note: string; dotted?: boolean; tip?: string }) {
  const name = (
    <span className={cn("text-neutral-100", dotted && "underline decoration-dotted decoration-line-strong underline-offset-4")}>
      {what}
    </span>
  );
  return (
    <div className="grid grid-cols-[minmax(0,9.5rem)_1fr] gap-3 px-3 py-1.5 text-sm">
      {tip ? (
        <Tooltip bubble side="up" className="min-w-0 truncate" content={<div className="text-xs">{tip}</div>}>
          {name}
        </Tooltip>
      ) : (
        <span className="min-w-0 truncate">{name}</span>
      )}
      <span className="text-muted">{note}</span>
    </div>
  );
}

/** The prompted tags the tagger saw itself: the bar's first part, folded. */
function SeenTags({ fb }: { fb: Feedback }) {
  const tags = fb.matched.filter((t) => !suggestedRemoval(fb, t));
  if (!tags.length) return null;
  return (
    <details className="group space-y-1.5">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-faint hover:text-neutral-200">
        <span className="h-1.5 w-1.5 rounded-full bg-brand-400" />
        Seen by the tagger
        <span className="tabular-nums text-line-strong">{tags.length}</span>
        <ChevronDown size={11} className="transition-transform group-open:rotate-180" />
      </summary>
      <p className="rounded-lg border border-line/70 bg-raised/20 px-3 py-1.5 text-sm leading-relaxed text-neutral-100">
        {tags.map(formatTag).join(", ")}
      </p>
    </details>
  );
}

/** The model's prompt fixes, each to tick for a remix that tries them. */
function TryFixes({ fixes, onRemix }: { fixes: Fix[]; onRemix?: (fixes: Fix[]) => void }) {
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const picked = fixes.filter((_, i) => !off.has(i));
  return (
    <div className="space-y-2">
      <Section title="Try in the prompt" count={fixes.length}>
        {fixes.map((f, i) => (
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
              <Tooltip bubble side="up" content={<div className="text-xs">{FIX[f.op].label}</div>}>
                <span role="img" className={f.op === "remove" ? "text-red-300" : "text-brand-300"} aria-label={FIX[f.op].label}>
                  {FIX[f.op].icon}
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
        ))}
      </Section>
      {onRemix && (
        <Button size="sm" variant="primary" disabled={!picked.length} onClick={() => onRemix(picked)}>
          <Shuffle size={13} /> {picked.length === 1 ? "Remix with 1 fix" : `Remix with ${picked.length} fixes`}
        </Button>
      )}
    </div>
  );
}

const FIX = {
  add: { icon: <Plus size={12} />, label: "Add" },
  remove: { icon: <Minus size={12} />, label: "Remove" },
  weight_up: { icon: <ArrowUp size={12} />, label: "Stronger" },
  weight_down: { icon: <ArrowDown size={12} />, label: "Weaker" },
};

// PROTOTYPE: what the Feedback tab leads with.
const LEADS: readonly Variant<"count" | "verdicts" | "list">[] = [
  { id: "count", label: "Count first (now)" },
  { id: "verdicts", label: "Verdicts first" },
  { id: "list", label: "One list to look at" },
];

/** The adherence count, small: a thin bar and one line, the legend on hover. */
function MiniMeter({ fb, model }: { fb: Feedback; model: string }) {
  const c = counts(fb);
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  if (!total) return null;
  return (
    <Tooltip
      side="up"
      className="block"
      content={
        <div className="space-y-0.5 text-xs">
          {PARTS.map((p) =>
            c[p.id] ? (
              <div key={p.id} className="flex items-center gap-1.5">
                <span className={cn("h-2 w-2 rounded-full", p.dot)} />
                <span className="tabular-nums">{c[p.id]}</span> {p.id === "llm" ? `found by ${model}` : p.label}
              </div>
            ) : null,
          )}
        </div>
      }
    >
      <div className="space-y-1.5">
        <div className="flex h-1 gap-px overflow-hidden rounded-full" aria-hidden="true">
          {PARTS.map((p) => (c[p.id] ? <div key={p.id} className={p.bar} style={{ flexGrow: c[p.id] }} /> : null))}
        </div>
        <div className="text-xs text-muted">
          <span className="tabular-nums text-neutral-200">{c.tagger + c.llm}</span> of{" "}
          <span className="tabular-nums">{total}</span> prompted tags made it in
        </div>
      </div>
    </Tooltip>
  );
}

/** A folded list of rows, for what is fine. */
function Fold({ title, dot, count, children }: { title: string; dot: string; count: number; children: React.ReactNode }) {
  if (!count) return null;
  return (
    <details className="group space-y-1.5">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-2xs font-medium uppercase tracking-wide text-faint hover:text-neutral-200">
        <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
        {title}
        <span className="tabular-nums text-line-strong">{count}</span>
        <ChevronDown size={11} className="transition-transform group-open:rotate-180" />
      </summary>
      <div className="divide-y divide-line/60 rounded-lg border border-line/70 bg-raised/20">{children}</div>
    </details>
  );
}

function verdicts(fb: Feedback) {
  const of = (v: string) => fb.missed.filter((m) => m.verdict === v && !suggestedRemoval(fb, m.tag));
  return {
    absent: of("absent"),
    partial: of("partial"),
    found: of("tagger_missed"),
    removals: fb.missed.filter((m) => suggestedRemoval(fb, m.tag)),
  };
}

/** B: one line saying what needs a look, the count small at the foot. */
function VerdictsFirst({ fb, model, onRemix }: { fb: Feedback; model: string; onRemix?: (fixes: Fix[]) => void }) {
  const { absent, partial, found, removals } = verdicts(fb);
  const parts = [
    absent.length && `${absent.length} missing`,
    partial.length && `${partial.length} partly there`,
    fb.unwanted.length && `${fb.unwanted.length} not asked for`,
  ].filter(Boolean);
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        {parts.length ? (
          <div className="flex items-center gap-2 text-lg font-semibold text-neutral-50">
            <AlertCircle size={18} className="shrink-0 text-amber-300" />
            {parts.join(" · ")}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-lg font-semibold text-emerald-100">
            <CheckCircle2 size={18} className="shrink-0 text-emerald-400" />
            Everything asked for is there
          </div>
        )}
        {fb.summary && <p className="text-sm leading-relaxed text-muted">{fb.summary}</p>}
      </div>
      {absent.length > 0 && (
        <Section title="Missing" dot="bg-amber-400" count={absent.length}>
          {absent.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
        </Section>
      )}
      {partial.length > 0 && (
        <Section title="Partly there" dot="bg-sky-400" count={partial.length}>
          {partial.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
        </Section>
      )}
      {fb.unwanted.length > 0 && (
        <Section title="Not asked for" dot="bg-rose-400" count={fb.unwanted.length}>
          {fb.unwanted.map((u, i) => <Row key={i} what={u.what} note={u.note} />)}
        </Section>
      )}
      {removals.length > 0 && (
        <Section title="Suggested removal" count={removals.length}>
          {removals.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
        </Section>
      )}
      {fb.fixes.length > 0 && <TryFixes fixes={fb.fixes} onRemix={onRemix} />}
      <MiniMeter fb={fb} model={model} />
      <Fold title="Tagger missed" dot="bg-emerald-400" count={found.length}>
        {found.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
      </Fold>
      <SeenTags fb={fb} />
      <div className="text-2xs text-faint">
        {fb.model.split("/").pop()} · {fb.secs}s
      </div>
    </div>
  );
}

const KIND = {
  absent: { dot: "bg-amber-400", label: "Missing" },
  partial: { dot: "bg-sky-400", label: "Partly there" },
  unwanted: { dot: "bg-rose-400", label: "Not asked for" },
  fix: { dot: "bg-brand-400", label: "Try" },
} as const;

/** C: the model's words first, then one list of what to look at, each
 * with the fix for it beside it, ticked for the remix. */
function OneList({ fb, model, onRemix }: { fb: Feedback; model: string; onRemix?: (fixes: Fix[]) => void }) {
  const { absent, partial, found } = verdicts(fb);
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const fixFor = (tag: string) => fb.fixes.findIndex((f) => f.tag === tag);
  const used = new Set<number>();
  const rows: { kind: keyof typeof KIND; what: string; note: string; fix: number }[] = [
    ...absent.map((m) => ({ kind: "absent" as const, what: formatTag(m.tag), note: m.note, fix: fixFor(m.tag) })),
    ...partial.map((m) => ({ kind: "partial" as const, what: formatTag(m.tag), note: m.note, fix: fixFor(m.tag) })),
    ...fb.unwanted.map((u) => ({ kind: "unwanted" as const, what: u.what, note: u.note, fix: -1 })),
  ];
  rows.forEach((r) => r.fix >= 0 && used.add(r.fix));
  fb.fixes.forEach((f, i) => {
    if (!used.has(i)) rows.push({ kind: "fix", what: formatTag(f.tag), note: f.why, fix: i });
  });
  const picked = fb.fixes.filter((_, i) => !off.has(i));
  const toggle = (i: number, on: boolean) =>
    setOff((old) => {
      const next = new Set(old);
      if (on) next.delete(i);
      else next.add(i);
      return next;
    });
  return (
    <div className="space-y-5">
      {fb.summary && <p className="text-[15px] leading-relaxed text-neutral-100">{fb.summary}</p>}
      {rows.length ? (
        <div className="space-y-2">
          <div className="divide-y divide-line/60 rounded-lg border border-line/70 bg-raised/20">
            {rows.map((r, i) => {
              const f = r.fix >= 0 ? fb.fixes[r.fix] : null;
              return (
                <div key={i} className="flex gap-2.5 px-3 py-2 text-sm">
                  <Tooltip bubble side="up" content={<div className="text-xs">{KIND[r.kind].label}</div>}>
                    <span role="img" aria-label={KIND[r.kind].label} className={cn("mt-1.5 block h-2 w-2 shrink-0 rounded-full", KIND[r.kind].dot)} />
                  </Tooltip>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-neutral-100">{r.kind === "fix" && f ? `${FIX[f.op].label}: ${r.what}` : r.what}</span>
                    </div>
                    {r.note && <div className="text-muted">{r.note}</div>}
                    {f && r.kind !== "fix" && (
                      <div className="flex items-center gap-1.5 text-xs text-brand-200">
                        {FIX[f.op].icon} {FIX[f.op].label} in the {f.where === "negative" ? "negative" : "prompt"}
                      </div>
                    )}
                  </div>
                  {f && onRemix && (
                    <Checkbox checked={!off.has(r.fix)} onChange={(on) => toggle(r.fix, on)} aria-label={`Try ${formatTag(f.tag)}`} />
                  )}
                </div>
              );
            })}
          </div>
          {onRemix && fb.fixes.length > 0 && (
            <Button size="sm" variant="primary" disabled={!picked.length} onClick={() => onRemix(picked)}>
              <Shuffle size={13} /> {picked.length === 1 ? "Remix with 1 fix" : `Remix with ${picked.length} fixes`}
            </Button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm font-medium text-emerald-100">
          <CheckCircle2 size={16} className="text-emerald-400" /> Nothing to look at
        </div>
      )}
      <MiniMeter fb={fb} model={model} />
      <Fold title="Tagger missed" dot="bg-emerald-400" count={found.length}>
        {found.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
      </Fold>
      <SeenTags fb={fb} />
      <div className="text-2xs text-faint">
        {fb.model.split("/").pop()} · {fb.secs}s
      </div>
    </div>
  );
}

export function Results({
  fb,
  inline = false,
  onRemix,
}: {
  fb: Feedback;
  inline?: boolean;
  /** Remixes the image with the fixes picked; none: the fixes are a list. */
  onRemix?: (fixes: Fix[]) => void;
}) {
  const lead = useVariant(LEADS);
  if (!inline && lead !== "count") {
    const m = fb.model.split("/").pop()?.split("-").slice(0, 2).join(" ") ?? "the LLM";
    return lead === "verdicts" ? <VerdictsFirst fb={fb} model={m} onRemix={onRemix} /> : <OneList fb={fb} model={m} onRemix={onRemix} />;
  }
  const model = fb.model.split("/").pop()?.split("-").slice(0, 2).join(" ") ?? "the LLM";
  const of = (v: string) => fb.missed.filter((m) => m.verdict === v && !suggestedRemoval(fb, m.tag));
  const removals = fb.missed.filter((m) => suggestedRemoval(fb, m.tag));
  const absent = of("absent");
  const partial = of("partial");
  const found = of("tagger_missed");
  return (
    <div className="space-y-5">
      <Adherence fb={fb} model={model} />
      {!inline && fb.summary && <p className="text-sm leading-relaxed text-neutral-100">{fb.summary}</p>}
      {removals.length > 0 && (
        <Section title="Suggested removal" count={removals.length}>
          {removals.map((m) => <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />)}
        </Section>
      )}
      {absent.length > 0 && (
        <Section title="Missing" dot="bg-amber-400" count={absent.length}>
          {absent.map((m) => (
            <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />
          ))}
        </Section>
      )}
      {partial.length > 0 && (
        <Section title="Partly there" dot="bg-sky-400" count={partial.length}>
          {partial.map((m) => (
            <Row key={m.tag} what={formatTag(m.tag)} note={m.note} />
          ))}
        </Section>
      )}
      {fb.unwanted.length > 0 && (
        <Section title="Not asked for" count={fb.unwanted.length}>
          {fb.unwanted.map((u, i) => (
            <Row key={i} what={u.what} note={u.note} />
          ))}
        </Section>
      )}
      {!inline && fb.fixes.length > 0 && <TryFixes fixes={fb.fixes} onRemix={onRemix} />}
      {found.length > 0 && (
        <Section title="Tagger missed" dot="bg-emerald-400" count={found.length}>
          {found.map((m) => (
            <Row
              key={m.tag}
              what={formatTag(m.tag)}
              note={m.note}
              dotted={!m.taggable}
              tip={m.taggable ? undefined : "Not a tag the tagger knows, so it can never see it"}
            />
          ))}
        </Section>
      )}
      <SeenTags fb={fb} />
      <div className="text-2xs text-faint">
        {fb.model.split("/").pop()} · {fb.secs}s
      </div>
    </div>
  );
}

/** A check of the image as it was: still shown, with a way to check it as
 * it is now. */
function Outdated({ onCheck }: { onCheck: () => void }) {
  return (
    <div role="status" className="mb-3 flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-200">
      <Tooltip bubble content={<span className="text-xs">The image, its prompt or its AI tags changed since</span>}>
        <span className="inline-flex items-center gap-1.5"><History size={13} /> Outdated check</span>
      </Tooltip>
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onCheck}>Check now</Button>
    </div>
  );
}

/** Stands in for the results while the model looks: same shape, no words. */
function Pending() {
  return (
    <div className="animate-pulse space-y-5" aria-busy="true" aria-label="Checking the image">
      <div className="space-y-2">
        <div className="h-7 w-48 rounded bg-raised" />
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

/**
 * The image view's Feedback tab: the LLM looks at the image next to its
 * prompt and the tagger's tags. The tab itself starts a check (it reads
 * Check until there's a result), or Generate's outputs are checked in the
 * background when that setting is on; the answer is kept for the image.
 */
export function FeedbackPanel({ imageId }: { imageId: string }) {
  const ready = useFeedbackReady();
  const { data: fb } = useFeedback(imageId, ready);
  const { start, busy, error } = useFeedbackRun(imageId);
  const startRemix = useStartRemix(imageId);
  const toast = useToast();
  if (!ready) return null;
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
  return (
    <>
      <VariantChip variants={LEADS} what="Feedback" />
      {(fb || error) && !busy && (
        <TabActions>
          <Tooltip content={fb ? "Check again" : "Try again"} bubble>
            <button type="button" onClick={start} className={TAB_ACTION} aria-label={fb ? "Check again" : "Try again"}>
              <RotateCcw size={15} />
            </button>
          </Tooltip>
        </TabActions>
      )}
      {error && !busy && <div className="mb-3 text-xs text-red-300">{errorText(error)}</div>}
      {fb?.outdated && !busy && <Outdated onCheck={start} />}
      {busy ? (
        <Pending />
      ) : (
        fb && <Results fb={fb} onRemix={remix ?? undefined} />
      )}
    </>
  );
}
