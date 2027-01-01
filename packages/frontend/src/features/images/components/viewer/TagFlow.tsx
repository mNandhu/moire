import React, { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, X } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";
import { FIND_ROOM, TAG_HIT } from "@/features/tags/components/TagFind";
import { findsTag } from "@/features/tags/lib/tagFind";
import { useTagMarks } from "@/features/tags/hooks/useTagMarks";
import { isIdentityTag } from "@/features/images/lib/identityHighlight";
import { identityFill, useHoveredIdentity } from "./CharacterHover";
import { characterHref, tagHref } from "@/features/characters/lib/character";
import { splitBoilerplate } from "@/features/tags/lib/boilerplate";
import { useBoilerplate } from "@/features/tags/lib/settingsQueries";
import { useTagFacets } from "@/features/tags/lib/queries";
import { FACET_LABEL, FACET_TINT, TAG_TINT_CLASS, tagMarkStyle, type Facet } from "@/features/tags/lib/tagColour";
import { adherenceGroups, formatWeight, tagName, type FlowTag, type TagGroup, type TagKind } from "@/features/tags/lib/tags";


/** A tag's own page: the character page for a character, else the tag page. */
const tagPageHref = (t: FlowTag) =>
  (t.kind === "character" ? characterHref : tagHref)(tagName(t.raw));

const KIND_TEXT: Record<TagKind, string> = {
  character: "text-brand-300 font-semibold",
  ai: "text-neutral-100",
  manual: "text-emerald-300",
  // Not coloured apart: once AI-tagged, prompt-only tags sit under their own
  // heading, and before that every tag is one. Grey here read as "unsure".
  prompt: "text-neutral-100",
};
const KIND_NOUN: Record<TagKind, string> = {
  character: "Character",
  ai: "AI tag",
  manual: "Your tag",
  prompt: "Prompt tag",
};
const ALSO_TEXT = { manual: "yours", prompt: "in the prompt" } as const;

/** The hover bubble's second line: what the tag is, what else stored the
 * same name, and how sure the tagger was. */
function tagDetail(t: FlowTag): string {
  const parts = [KIND_NOUN[t.kind]];
  if (t.also?.length) parts.push(`also ${t.also.map((k) => ALSO_TEXT[k]).join(" and ")}`);
  if (t.confidence != null) parts.push(`${Math.round(t.confidence * 100)}% confident`);
  if (t.weight != null) parts.push(`prompted at ${formatWeight(t.weight)}`);
  if (t.blind) parts.push("not a tag the tagger knows, so it can never see it");
  return parts.join(" · ");
}

// One step, not a fade by confidence: a fade made sure tags look half-unsure
// and blurred into everything else drawn lighter. Below this, a tag is dimmed.
const UNSURE_BELOW = 0.5;
const UNSURE_OPACITY = 0.55;
const isMine = (t: FlowTag) => t.kind === "manual" || !!t.also?.includes("manual");
const unsure = (t: FlowTag) => t.confidence != null && t.confidence < UNSURE_BELOW;

// The side panel's background (tailwind `surface`): what a rainbow-outlined
// tag paints inside its border.
const PANEL_GROUND = "#15141c";

// Prompt adherence groups, in reading order. The swatch colours the group's
// share of the summary bar: what the prompt got in brand, what the
// tagger added in a quieter brand, what the prompt missed in amber.
const GROUPS: { id: TagGroup; label: string; swatch: string }[] = [
  { id: "matched", label: "Prompted and seen", swatch: "bg-brand-400" },
  { id: "unprompted", label: "Seen, not prompted", swatch: "bg-brand-400/35" },
  { id: "missed", label: "Prompted, not seen", swatch: "bg-amber-400/80" },
  { id: "mine", label: "Your tags", swatch: "bg-emerald-400/80" },
];

// Tag runs: roomier than body text, so a long list reads as tags, not a wall.
const RUN_TEXT = "text-sm leading-8";

const FACET_ORDER = Object.keys(FACET_LABEL) as Facet[];

// How far a tag outside the picked facet fades.
const UNPICKED_OPACITY = 0.2;

// How far the rest fade while a pointed-at character's identity tags light up.
const NOT_IDENTITY_OPACITY = 0.35;

/** A tag group's heading: a quiet caption with its count. With `onPick`,
 * a toggle that fades every other group's tags. */
function GroupHeading({
  label,
  count,
  picked,
  onPick,
}: {
  label: string;
  count: number;
  picked?: boolean;
  onPick?: () => void;
}) {
  const body = (
    <>
      {label}
      <span className="tabular-nums text-line-strong">{count}</span>
    </>
  );
  const cls = "mb-0.5 flex items-baseline gap-1.5 text-2xs uppercase tracking-wide";
  if (!onPick) return <div className={`${cls} text-faint`}>{body}</div>;
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={`${cls} ${picked ? "text-neutral-100" : "text-faint hover:text-neutral-200"}`}
    >
      {body}
    </button>
  );
}

/**
 * An image's tags as comma-separated runs, like a prompt: dense, easy to read
 * top to bottom and to copy. With both a prompt and AI tags, they split by
 * prompt adherence (features/tags/lib/tags.ts adherenceGroups) under a bar of how much of
 * the prompt the tagger saw, and a tint marks each tag's facet (look,
 * outfit, pose...); otherwise by facet, under headings. An unsure AI tag is
 * dimmed one step, and hair and eye tags are outlined in their colour
 * (features/tags/lib/tagColour.ts). Each tag opens its tag page (a character's, its
 * character page).
 */
export function TagFlow({
  tags,
  onRemove,
  removable,
  find = "",
}: {
  tags: FlowTag[];
  /** What is typed to find a tag (TagFind): the others fade. */
  find?: string;
  /** Removes your own copy of a tag (its bare name). */
  onRemove?: (name: string) => void;
  /** Show every remove button, not only on hover (while adding tags). */
  removable?: boolean;
}) {
  const { data: facets } = useTagFacets();
  const facetOf = useCallback(
    (raw: string): Facet | null => facets?.[tagName(raw).toLowerCase()] ?? null,
    [facets],
  );
  // Boilerplate (Settings) folds into one quiet toggle at the end, so the
  // tags that describe this image lead instead of "masterpiece, best quality".
  const isBoilerplate = useBoilerplate();
  const { kept, boilerplate } = useMemo(
    () => splitBoilerplate(tags, (t) => t.raw, isBoilerplate),
    [tags, isBoilerplate],
  );
  const [openBoilerplate, setShowBoilerplate] = useState(false);
  const finding = !!find.trim();
  const isFound = (t: FlowTag) => finding && findsTag(find, tagName(t.raw), t.label);
  // Folded, a tag found in it couldn't be shown.
  const showBoilerplate = openBoilerplate || boilerplate.some(isFound);
  const groups = useMemo(() => adherenceGroups(kept), [kept]);
  const shown = showBoilerplate ? [...kept, ...boilerplate] : kept;
  // Ungrouped, your own tags are told apart by colour alone: key it.
  const keyMine = !groups && kept.some((t) => t.kind === "manual");
  const marks = useTagMarks();
  // A facet picked from the key or a heading: the other tags fade, so its
  // own stand out where they are.
  const [chosen, setPicked] = useState<Facet | null>(null);
  const pick = (f: Facet) => setPicked((p) => (p === f ? null : f));
  // Only while a tag of it is on show (with its button to undo it): once its
  // last tag goes, or the layout drops the key, nothing stays faded.
  const picked = chosen && shown.some((t) => facetOf(t.raw) === chosen) ? chosen : null;
  const fade = (raw: string) => (picked && facetOf(raw) !== picked ? UNPICKED_OPACITY : 1);
  // A character pointed at in the panel: their identity tags light up, the
  // rest fade (only when some are here, so nothing dims for nothing).
  const identity = useHoveredIdentity();
  const lit = identity && shown.some((t) => isIdentityTag(t.raw, identity.names)) ? identity : null;
  const isLit = (raw: string) => !!lit && isIdentityTag(raw, lit.names);
  // In the character's own colour, as the prompt's marks.
  const litStyle = lit
    ? ({ "--tag-tint": identityFill(lit.color), boxShadow: `inset 0 0 0 1px ${lit.color}` } as React.CSSProperties)
    : undefined;
  // Facet groups when there is no prompt/AI split to show; one run if every
  // tag lands in the same one (facets still loading, or all "other").
  const byFacet = useMemo(() => {
    if (groups) return null;
    const out = new Map<Facet | null, FlowTag[]>();
    for (const f of [...FACET_ORDER, null]) out.set(f, []);
    for (const t of kept) out.get(facetOf(t.raw))!.push(t);
    const filled = [...out].filter(([, list]) => list.length);
    return filled.length > 1 ? filled : null;
  }, [groups, kept, facetOf]);
  // Under facet headings the tints need no key.
  const shownFacets = marks.tints && !byFacet
    ? (Object.keys(FACET_TINT) as Facet[]).filter((f) => shown.some((t) => facetOf(t.raw) === f))
    : [];
  const run = (list: FlowTag[]) =>
    list.map((t, i) => (
      <React.Fragment key={t.raw}>
        <span className="group/tag relative">
        <Tooltip
          bubble
          side="up"
          className="inline"
          content={
            <>
              <div className="font-medium">{t.label}</div>
              <div className="text-xs text-muted">{tagDetail(t)}</div>
            </>
          }
        >
          <Link
            to={tagPageHref(t)}
            {...{ [TAG_HIT]: isFound(t) ? "" : undefined }}
            className={`${FIND_ROOM} scroll-mt-14 rounded px-0.5 -mx-0.5 ${TAG_TINT_CLASS} hover:bg-raised hover:underline ${KIND_TEXT[t.kind]} ${
              t.blind ? "underline decoration-dotted decoration-neutral-500 underline-offset-4" : ""
            }`}
            style={
              finding
                ? { ...tagMarkStyle(t.raw, facetOf(t.raw), PANEL_GROUND, marks), opacity: isFound(t) ? 1 : UNPICKED_OPACITY }
                : isLit(t.raw)
                ? litStyle
                : {
                    ...tagMarkStyle(t.raw, facetOf(t.raw), PANEL_GROUND, marks),
                    opacity: (unsure(t) ? UNSURE_OPACITY : 1) * fade(t.raw) * (lit ? NOT_IDENTITY_OPACITY : 1),
                  }
            }
          >
            {t.label}
            {t.weight != null && (
              <span className="ml-0.5 text-[10px] tabular-nums text-amber-300">{formatWeight(t.weight)}</span>
            )}
          </Link>
        </Tooltip>
        {onRemove && isMine(t) && (
          // A badge on the tag's corner: no room taken, nothing reflows.
          <button
            type="button"
            // Focus stays where it was: blurring an empty add field closes
            // it, and the tags shifting up would lose this click.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onRemove(tagName(t.raw))}
            aria-label={`Remove ${t.label}`}
            className={`absolute -right-2 -top-2 z-10 inline-flex h-4 w-4 items-center justify-center rounded-full border border-line bg-raised text-muted leading-none hover:border-red-400/60 hover:text-red-300 focus-visible:opacity-100 ${
              removable ? "" : "opacity-0 group-hover/tag:opacity-100"
            }`}
          >
            <X size={10} />
          </button>
        )}
        </span>
        {i < list.length - 1 && <span className="text-line-strong">, </span>}
      </React.Fragment>
    ));
  // What every layout ends on: boilerplate as one more group, whose heading
  // folds it away or opens it, its tags dimmed.
  const tail = (
    <>
      {boilerplate.length > 0 && (
        <div className="mt-2 leading-normal">
          <button
            type="button"
            onClick={() => setShowBoilerplate((v) => !v)}
            aria-expanded={showBoilerplate}
            className="mb-0.5 flex items-baseline gap-1.5 text-2xs uppercase tracking-wide text-faint hover:text-neutral-200"
          >
            Boilerplate
            <span className="tabular-nums text-line-strong">{boilerplate.length}</span>
            <ChevronDown
              size={11}
              className={`self-center transition-transform ${showBoilerplate ? "rotate-180" : ""}`}
            />
          </button>
          {showBoilerplate && <div className={`${RUN_TEXT} ${finding ? "" : "opacity-50"}`}>{run(boilerplate)}</div>}
        </div>
      )}
    </>
  );
  // The facet key is a filter: it leads, so a long list doesn't bury it.
  const facetKey = shownFacets.length > 0 && (
    <div className="flex flex-wrap gap-1.5 text-2xs">
      {shownFacets.map((f) => (
        <button
          key={f}
          type="button"
          aria-pressed={picked === f}
          onClick={() => pick(f)}
          className={`rounded px-1.5 py-0.5 text-neutral-200 transition-opacity ${
            picked === f ? "ring-1 ring-neutral-300" : picked ? "opacity-50 hover:opacity-100" : "hover:ring-1 hover:ring-line-strong"
          }`}
          style={{ backgroundColor: FACET_TINT[f] }}
        >
          {FACET_LABEL[f]}
        </button>
      ))}
    </div>
  );
  const asked = groups ? groups.matched.length + groups.missed.length : 0;
  return (
    <div className="space-y-4">
      {groups ? (
        <>
          {/* How much of the prompt shows in the image, and what came unasked. */}
          {asked > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-neutral-200">
                  <span className="text-sm font-semibold tabular-nums">{groups.matched.length}</span>
                  <span className="text-muted"> of {asked} prompted tags seen</span>
                </span>
                {groups.unprompted.length > 0 && (
                  <span className="text-faint tabular-nums">+{groups.unprompted.length} unprompted</span>
                )}
              </div>
              <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                {GROUPS.filter((g) => g.id !== "mine").map((g) =>
                  groups[g.id].length ? (
                    <div key={g.id} className={g.swatch} style={{ flexGrow: groups[g.id].length }} />
                  ) : null,
                )}
              </div>
            </div>
          )}
          {facetKey}
          {GROUPS.map((g) =>
            groups[g.id].length ? (
              <div key={g.id}>
                <GroupHeading label={g.label} count={groups[g.id].length} />
                <div className={RUN_TEXT}>{run(groups[g.id])}</div>
              </div>
            ) : null,
          )}
          <div className={RUN_TEXT}>{tail}</div>
        </>
      ) : byFacet ? (
        <>
          {byFacet.map(([f, list]) => (
            <div key={f ?? "other"}>
              <GroupHeading
                label={f ? FACET_LABEL[f] : "other"}
                count={list.length}
                picked={!!f && picked === f}
                onPick={f ? () => pick(f) : undefined}
              />
              <div className={RUN_TEXT}>{run(list)}</div>
            </div>
          ))}
          <div className={RUN_TEXT}>{tail}</div>
        </>
      ) : (
        <>
        {facetKey}
        <div className={RUN_TEXT}>
          {run(kept)}
          {tail}
        </div>
        </>
      )}
      {(keyMine || shown.some(unsure)) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-faint">
          {keyMine && <span className={KIND_TEXT.manual}>yours</span>}
          {shown.some(unsure) && <span style={{ opacity: UNSURE_OPACITY }}>fainter = less confident</span>}
        </div>
      )}
    </div>
  );
}
