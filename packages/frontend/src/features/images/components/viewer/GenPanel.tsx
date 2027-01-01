import { useModelName } from "@/features/civitai/hooks/useModelName";
import { useCopy } from "@/hooks/useCopy";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Workflow } from "lucide-react";
import { FoldButton } from "@/components/ui/Disclosure";
import { cn } from "@/lib/cn";
import { imageDocKey } from "@/features/images/lib/feedCache";
import { galleryHref } from "@/features/images/lib/imageFilter";
import { fitLines } from "@/features/images/lib/fitLines";
import { useRemix, type RemixInfo } from "@/features/generate/lib/generate";
import { rulesHref } from "@/features/metadata/lib/workflows";
import { ResolvePromptDialog } from "@/features/metadata/components/ResolvePromptDialog";
import { ImageMoreSeeds } from "@/features/generate/components/MoreSeeds";
import { ImageStyle } from "@/features/generate/components/ImageStyle";
import { ImageHires } from "@/features/generate/components/Hires";
import { StartFromImage } from "@/features/generate/components/StartImage";
import { RemixButton, WorkflowLine } from "@/features/generate/components/Remix";
import { BatchStrip } from "./BatchStrip";
import { stripOf } from "@/features/images/lib/batchStrip";
import { TAB_ACTION, TAB_WORDS, TabActions } from "./TabActions";
import { Tooltip } from "@/components/ui/Tooltip";
import { maskWord, promptRuns } from "@/features/images/lib/promptRuns";
import { identityFill, useHoveredIdentity, type HoveredIdentity } from "./CharacterHover";
import { useLocalPref } from "@/hooks/useLocalPref";
import { SENSITIVITY_KEY, useSensitivity } from "@/features/tags/lib/sensitivityQueries";
import type { ImageDetail } from "@/features/images/lib/imageFilter";
import { term, termText } from "@/features/images/lib/query";

const COPIED_MS = 1500;

/** A small key/value pill for the "Other metadata" row; a click copies its
 * value, and a bubble says so. */
export function MetaChip({ label, value }: { label: string; value: string | number | null | undefined }) {
  const copy = useCopy();
  // Counts copies, so another click starts the "Copied" moment over.
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(0), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  if (value == null || value === "") return null;
  return (
    <Tooltip
      bubble
      side="up"
      held={!!copied}
      className="max-w-full"
      content={copied
        ? <span role="status" className="inline-flex items-center gap-1.5">Copied <Check size={14} className="text-emerald-400" /></span>
        : "Click to copy"}
    >
      <button
        type="button"
        onClick={async () => { if (await copy(String(value))) setCopied((n) => n + 1); }}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-left text-xs tabular-nums transition-colors hover:border-line-strong"
      >
        <span className="shrink-0 text-faint">{label}</span>{" "}
        <span className="min-w-0 text-neutral-100 [overflow-wrap:anywhere]">{value}</span>
      </button>
    </Tooltip>
  );
}

function ResourceRow({
  name,
  badge,
  sub,
  to,
}: {
  name: string;
  badge: string;
  sub?: string;
  /** Gallery link showing every image that used this resource. */
  to?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        {to ? (
          <Link
            to={to}
            className="block text-sm text-neutral-100 truncate hover:underline"
          >
            {name}
          </Link>
        ) : (
          <div className="text-sm text-neutral-100 truncate">
            {name}
          </div>
        )}
        {sub && <div className="text-xs text-faint">{sub}</div>}
      </div>
      <span className="shrink-0 text-2xs px-1.5 py-0.5 rounded-md bg-raised border border-line text-muted">
        {badge}
      </span>
    </div>
  );
}

function CopyButton({ text, label }: { text?: string | null; label: string }) {
  const copy = useCopy();
  if (!text) return null;
  return (
    <button
      type="button"
      onClick={() => void copy(text, `${label} copied`)}
      className="p-1.5 rounded-md text-muted hover:text-white hover:bg-raised transition-colors"
      aria-label={`Copy ${label.toLowerCase()}`}
    >
      <Copy size={14} />
    </button>
  );
}

/** The details panel's scroller and the content inside it. */
export const PanelFit = React.createContext<{ scroller: HTMLElement; content: HTMLElement } | null>(null);

// "Show more" (a 16px line) and its top margin.
const TOGGLE_HEIGHT = 20;

/**
 * Prompt / negative-prompt text. With `fit` (the prompt: what most people
 * open an image for), it shows as many lines as fill the panel without making
 * it scroll, so a short panel isn't left empty below a clipped prompt nor a
 * full one pushed into scrolling; past that, "Show more". Otherwise 3 lines.
 * Words the sensitivity filter hides show blurred until clicked.
 */
export function PromptBlock({
  text,
  fit = false,
  highlight,
  hidden,
  revealKey,
}: {
  text: string;
  fit?: boolean;
  /** A pointed-at character's identity tags, to light up in their colour. */
  highlight?: HoveredIdentity | null;
  /** Where the text holds words the sensitivity filter hides (the server's
   * ranges); drawn blurred until clicked. */
  hidden?: readonly (readonly number[])[];
  /** What a reveal belongs to (the image): another image, even with the same
   * prompt, starts blurred again. */
  revealKey: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const runs = useMemo(
    () => (highlight || hidden?.length ? promptRuns(text, highlight?.names ?? null, hidden) : null),
    [text, highlight, hidden],
  );
  const lit = !!runs?.some((r) => r.kind === "lit");
  // Revealed hidden words, by where each starts in this image's text.
  const at = `${revealKey}\u0000${text}`;
  const [revealed, setRevealed] = useState<{ at: string; words: ReadonlySet<number> }>({ at, words: new Set() });
  const shown = revealed.at === at ? revealed.words : null;
  const reveal = (word: number) =>
    setRevealed((r) => ({ at, words: new Set([...(r.at === at ? r.words : []), word]) }));
  const [lines, setLines] = useState<number | null>(fit ? null : 3);
  const panel = React.useContext(PanelFit);
  const block = useRef<HTMLDivElement>(null);
  const para = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const box = block.current;
    const p = para.current;
    if (!box || !p || expanded) return;
    const measure = () => {
      // Hidden (the other tab is showing): nothing to measure; keep the clamp.
      if (!p.clientWidth) return;
      const lineHeight = parseFloat(getComputedStyle(p).lineHeight) || 20;
      if (!fit || !panel) {
        setLines(p.scrollHeight > 3 * lineHeight + 1 ? 3 : null);
        return;
      }
      // What the rest of the panel takes, whatever this block shows now.
      // Exact heights, not rounded offsets, and a hair of slack: rounding
      // left a 2px scroll at some panel heights.
      const others = panel.content.getBoundingClientRect().height - box.getBoundingClientRect().height;
      setLines(
        fitLines({
          available: panel.scroller.clientHeight - others - 2,
          lineHeight,
          fullHeight: p.scrollHeight,
          toggleHeight: TOGGLE_HEIGHT,
        }),
      );
    };
    measure();
    // Again when the panel resizes or the content around this block lands or
    // folds (characters, the outfit board, the workflow line, the other tab).
    // Committed at once: the observer runs before the frame paints, a plain
    // update after it, which showed the old clamp pushed down for a frame.
    const ro = new ResizeObserver(() => flushSync(measure));
    // Watch everything beside this block and its ancestors, never the text or
    // its ancestors: a clamp resizes those, and an observed element resized
    // from its own callback is a ResizeObserver loop. Rewatched as children
    // come and go, without re-observing a watched one: that restarts it, and
    // a restart from inside a frame's observer round is a loop too.
    const watched = new Set<Element>();
    const watch = () => {
      if (!panel) return;
      const next = new Set<Element>([panel.scroller]);
      for (let el: Element = box; el !== panel.content && el.parentElement; el = el.parentElement) {
        for (const sib of el.parentElement.children) if (sib !== el) next.add(sib);
      }
      for (const el of watched) if (!next.has(el)) ro.unobserve(el);
      for (const el of next) if (!watched.has(el)) ro.observe(el);
      watched.clear();
      next.forEach((el) => watched.add(el));
    };
    watch();
    const mo = panel ? new MutationObserver(watch) : null;
    mo?.observe(panel!.content, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo?.disconnect();
    };
    // A reveal swaps a word's stand-in for the word, which can rewrap.
  }, [text, expanded, fit, panel, shown?.size]);
  const clamped = !expanded && lines != null;
  return (
    <div ref={block}>
      <p
        ref={para}
        className={cn(
          "text-sm whitespace-pre-wrap break-words transition-colors",
          lit ? "text-neutral-500" : "text-neutral-300",
        )}
        style={
          clamped
            ? { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: lines, overflow: "hidden" }
            : undefined
        }
      >
        {runs
          ? runs.map((r) =>
              r.kind === "hidden" && !shown?.has(r.word!) ? (
                // The word itself is not in the page until revealed (Find,
                // a selection and a screen reader would read it): a
                // same-shaped stand-in is drawn blurred in its place.
                <button
                  key={r.start}
                  type="button"
                  onClick={() => reveal(r.word!)}
                  // Tabbing to one the clamp hides opens the rest.
                  onFocus={(e) => {
                    if (!clamped || !para.current) return;
                    if (e.currentTarget.getBoundingClientRect().bottom > para.current.getBoundingClientRect().bottom + 1) {
                      setExpanded(true);
                    }
                  }}
                  aria-label="Show a word the sensitivity filter hides"
                  className="cursor-pointer select-none rounded-sm opacity-[0.22] blur-[3px] transition-opacity hover:opacity-40"
                >
                  <span aria-hidden="true">{maskWord(r.text)}</span>
                </button>
              ) : r.kind === "lit" && highlight ? (
                <mark
                  key={r.start}
                  className="rounded-sm text-white"
                  style={{ backgroundColor: identityFill(highlight.color), boxShadow: `0 0 0 1px ${highlight.color}` }}
                >
                  {r.text}
                </mark>
              ) : (
                <React.Fragment key={r.start}>{r.text}</React.Fragment>
              ),
            )
          : text}
      </p>
      {(clamped || expanded) && (
        // A block, so it takes exactly TOGGLE_HEIGHT, not a taller line box.
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="block mt-1 text-xs text-brand-300 hover:text-brand-200"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** Stands in for prompt text while the image's document catches up with the
 * sensitivity filter. */
function PromptPending() {
  return <div aria-hidden="true" className="h-5 w-2/3 rounded bg-white/5 motion-safe:animate-pulse" />;
}

/** A prompt section's heading, folding its text. Copy stays beside it, so a
 * folded prompt can still be copied. */
function SectionToggle({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <FoldButton open={open} onToggle={onToggle} chevron="text-muted" className="gap-1 text-sm font-semibold hover:text-white">{label}</FoldButton>
  );
}

// A prompt found by keywords (services/metadata/prompt_guess.py), not by following the
// workflow to its sampler.
function GuessedBadge({ onResolve }: { onResolve?: () => void }) {
  return (
    <>
    <Tooltip content="Picked by keyword match: the workflow doesn't show where its prompt goes. Resolve it to be certain.">
      <span className="text-2xs px-1.5 py-0.5 rounded-md border border-amber-400/30 text-amber-300">Guessed</span>
    </Tooltip>
    {onResolve && (
      <button type="button" onClick={onResolve} className="text-2xs text-brand-300 hover:text-brand-200">
        Resolve
      </button>
    )}
    </>
  );
}

export function GenPanel({
  imageId,
  gen,
  width,
  height,
  onCopyAll,
  batchScope,
  thumbUrl,
  genBatch,
  hiddenSpans,
  hiddenLevel,
  hiddenBlur,
  docId = imageId,
}: {
  imageId: string;
  /** The id the viewer's image document query is keyed by (the URL's
   * spelling, which may differ from `imageId` in its slashes). */
  docId?: string;
  gen: import("@/features/metadata/lib/gen").GenMeta | null;
  width?: number;
  height?: number;
  onCopyAll: () => void;
  /** The viewer's filters, less any batch grouping (serializeFiltersForPeek). */
  batchScope: string;
  thumbUrl?: string | null;
  /** The Generation batch the image came from, if Moiré queued it. */
  genBatch?: number | null;
  /** Where the prompts hold words the sensitivity filter hides (the image
   * document's ranges), and the filter level they were read under. */
  hiddenSpans?: ImageDetail["hidden_spans"];
  hiddenLevel?: ImageDetail["hidden_level"];
  hiddenBlur?: ImageDetail["hidden_blur"];
}) {
  const { data: remix } = useRemix(imageId, !!gen?.source);
  const identity = useHoveredIdentity();
  const nameOf = useModelName();
  // A document read under another filter level (cached from before a change
  // here, or one made on another device) may leave words unmarked: its
  // prompts wait for the fresh one rather than show them.
  const filter = useSensitivity().data;
  const spansStale =
    !!filter && ((hiddenLevel ?? null) !== filter.max_level || (hiddenBlur ?? true) !== (filter.blur_prompts ?? true));
  // The prompt is what most people open an image for; the negative is
  // rarely read, so it starts folded. Each remembers its last state.
  const [promptOpen, setPromptOpen] = useLocalPref("imageView:promptOpen", true);
  const [negativeOpen, setNegativeOpen] = useLocalPref("imageView:negativeOpen", false);
  const [resolving, setResolving] = useState<"prompt" | "negative" | null>(null);
  const qc = useQueryClient();
  useEffect(() => {
    if (!spansStale) return;
    // Either side may be the stale one: a fresh document under a setting
    // changed elsewhere disagrees with a cached filter.
    void qc.invalidateQueries({ queryKey: imageDocKey(docId) });
    void qc.invalidateQueries({ queryKey: SENSITIVITY_KEY, exact: true });
  }, [spansStale, qc, docId]);
  // The pin re-reads the workflow's images in the background: look again as it lands.
  const reread = () => {
    for (const ms of [800, 3000]) window.setTimeout(() => void qc.invalidateQueries({ queryKey: imageDocKey(docId) }), ms);
  };
  if (!gen || !gen.source) {
    return (
      <section className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <p className="text-sm text-muted">No generation data in this file.</p>
          <ImageHires info={{ image_id: imageId, source: "", workflow: null, seed: null, batch: null }} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <MetaChip label="Width" value={width} />
          <MetaChip label="Height" value={height} />
        </div>
      </section>
    );
  }
  // Until the read lands (or if it fails), what the image's own data says,
  // so the header doesn't jump.
  const info: RemixInfo = remix ?? {
    image_id: imageId,
    source: gen.source,
    workflow:
      gen.source === "comfyui" && gen.workflow_sig
        ? { family: null, family_name: null, file_name: null, workflow_sig: gen.workflow_sig }
        : null,
    seed: gen.seed ?? null,
    batch: null,
  };
  const strip = stripOf(genBatch, gen.group_id);
  const editRule = gen.workflow_sig && (
    <Link
      to={rulesHref(null, gen.workflow_sig)}
      className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200"
    >
      <Workflow size={12} /> Edit rule
    </Link>
  );
  return (
    <section className="px-4 py-4 space-y-4">
      {resolving && <ResolvePromptDialog open onClose={() => setResolving(null)} gen={gen} field={resolving} onSaved={reread} />}
      <TabActions>
        <RemixButton info={info} words={TAB_WORDS} />
        {/* Copy sits last in every tab's actions. */}
        <button
          type="button"
          onClick={onCopyAll}
          className={TAB_ACTION}
          aria-label="Copy all generation data"
        >
          <Copy size={15} />
        </button>
      </TabActions>

      {/* Nothing to do with it (no ComfyUI): no row. */}
      <div className="space-y-1.5 border-y border-line py-2 [&:not(:has(a,button))]:hidden">
        {info.workflow && <WorkflowLine info={info} imageId={imageId} />}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {editRule}
          <div className="ml-auto flex flex-wrap items-center gap-x-4">
            <StartFromImage info={info} size={{ width, height }} />
            <ImageHires info={info} />
            <ImageMoreSeeds info={info} />
          </div>
        </div>
      </div>

      {(gen.model || !!gen.loras?.length || !!gen.embeddings?.length) && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="shrink-0 text-xs font-medium text-muted">
              Resources used
            </div>
            <ImageStyle imageId={imageId} gen={gen} hideNegative={spansStale || !!hiddenSpans?.negative?.length} />
          </div>
          {gen.model && (
            <ResourceRow
              name={nameOf("checkpoint", gen.model)}
              badge="Checkpoint"
              to={galleryHref({ model: gen.model })}
            />
          )}
          {gen.loras?.map((l) => (
            <ResourceRow
              key={l.name}
              name={nameOf("lora", l.name)}
              badge="LoRA"
              sub={l.strength != null ? `Strength ${l.strength}` : undefined}
              to={galleryHref({ q: termText(term("lora", l.name)) })}
            />
          ))}
          {gen.embeddings?.map((e) => (
            <ResourceRow
              key={`${e.name}:${e.negative}`}
              name={nameOf("embedding", e.name)}
              badge="Embedding"
              sub={e.negative ? "In the negative prompt" : undefined}
              to={galleryHref({ q: termText(term("embedding", e.name)) })}
            />
          ))}
        </div>
      )}

      {gen.prompt && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SectionToggle label="Prompt" open={promptOpen} onToggle={() => setPromptOpen((v) => !v)} />
              <span className="text-2xs uppercase px-1.5 py-0.5 rounded-md bg-raised border border-line text-muted">
                {gen.source}
              </span>
              {gen.guessed?.includes("prompt") && <GuessedBadge onResolve={gen.workflow_sig ? () => setResolving("prompt") : undefined} />}
            </div>
            <CopyButton text={gen.prompt} label="Prompt" />
          </div>
          {promptOpen &&
            (spansStale ? (
              <PromptPending />
            ) : (
              <PromptBlock
                text={gen.prompt}
                fit
                highlight={identity}
                hidden={hiddenSpans?.prompt}
                revealKey={imageId}
              />
            ))}
        </div>
      )}

      {gen.negative && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SectionToggle
                label="Negative prompt"
                open={negativeOpen}
                onToggle={() => setNegativeOpen((v) => !v)}
              />
              {gen.guessed?.includes("negative") && <GuessedBadge onResolve={gen.workflow_sig ? () => setResolving("negative") : undefined} />}
            </div>
            <CopyButton text={gen.negative} label="Negative prompt" />
          </div>
          {negativeOpen &&
            (spansStale ? (
              <PromptPending />
            ) : (
              <PromptBlock text={gen.negative} hidden={hiddenSpans?.negative} revealKey={imageId} />
            ))}
        </div>
      )}

      <div className="space-y-2">
        <div className="text-xs font-medium text-muted">
          Other metadata
        </div>
        <div className="flex flex-wrap gap-1.5">
          <MetaChip label="CFG" value={gen.cfg} />
          <MetaChip label="Clip skip" value={gen.clip_skip} />
          <MetaChip label="Steps" value={gen.steps} />
          <MetaChip label="Sampler" value={gen.sampler} />
          <MetaChip label="Seed" value={gen.seed} />
          <MetaChip label="Width" value={width} />
          <MetaChip label="Height" value={height} />
        </div>
      </div>

      {strip && <BatchStrip of={strip} scope={batchScope} currentId={imageId} currentThumb={thumbUrl} />}
    </section>
  );
}
