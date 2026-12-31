import { useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { Disclosure } from "@/components/ui/Disclosure";
import { formatTag, formatWeight } from "@/features/tags/lib/tags";
import { FACET_COLOUR, FACET_LABEL, tagMarkStyle, type Facet } from "@/features/tags/lib/tagColour";
import { useTagFacets } from "@/features/tags/lib/queries";
import { useTagMarks } from "@/features/tags/hooks/useTagMarks";
import { maskWord } from "@/features/images/lib/promptRuns";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import type { Recipe, Term } from "../lib/recipes";
import { differs, NONE, recipeTable, UNSTATED, type Group, type Row, type TermDiff } from "../lib/recipeTable";
import { Letter, Letters } from "./Letter";

const UNKNOWN_STRENGTH = "Strength not recorded";
const HEADING = "text-[13px] font-medium text-neutral-200";
const LINE = "grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 text-[13px] leading-5";
const FACETS = Object.keys(FACET_LABEL) as Facet[];

/** A term's words; one the sensitivity filter hides, blurred until pressed
 * (and not in the page until then, as in the viewer's prompt). */
function Words({ text, hidden }: { text: string; hidden: boolean }) {
  const [shown, setShown] = useState(false);
  if (!hidden || shown) return <>{formatTag(text)}</>;
  return (
    <button type="button" aria-label="Show a word the sensitivity filter hides" onClick={() => setShown(true)}
      className="cursor-pointer select-none opacity-30 blur-[3px] transition-opacity hover:opacity-50">
      <span aria-hidden="true">{maskWord(formatTag(text))}</span>
    </button>
  );
}

/** What the panel's tags are drawn on (tailwind `surface`). */
const GROUND = "#15141c";

const Dot = ({ of }: { of: Facet }) => <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: FACET_COLOUR[of] }} />;

/** What the dots on these terms stand for. */
function DotKey({ terms }: { terms: readonly Term[] }) {
  const { data: facets } = useTagFacets();
  const marks = useTagMarks();
  const used = marks.tints ? FACETS.filter((f) => terms.some((t) => !t.hidden && facets?.[t.text] === f)) : [];
  if (!used.length) return null;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-muted">
      {used.map((f) => <span key={f} className="inline-flex items-center gap-1.5"><Dot of={f} />{FACET_LABEL[f]}</span>)}
    </span>
  );
}

/** A run of terms, one kind after the other in the image view's colours, hair
 * and eyes ringed in their own. The kind is a dot, not the wash it is there:
 * in a diff, a red fill says the tag was taken out. */
function TermRun({ terms, quiet }: { terms: readonly Term[]; quiet?: boolean }) {
  const { data: facets } = useTagFacets();
  const marks = useTagMarks();
  const runs = [...FACETS, undefined].flatMap((f) => terms.filter((t) => facets?.[t.text] === f || (!f && !FACETS.includes(facets?.[t.text] as Facet))));
  return (
    <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
      {runs.map((t) => {
        // A hidden word isn't told by its colour either.
        const facet = t.hidden ? undefined : facets?.[t.text];
        return (
          <span key={t.text} style={t.hidden ? undefined : tagMarkStyle(t.text, facet, GROUND, { ...marks, tints: false })}
            className={cn("inline-flex max-w-full items-center gap-1.5 rounded bg-white/[0.06] px-1.5 py-0.5 text-[13px] leading-5 [overflow-wrap:anywhere]", quiet ? "text-neutral-300" : "text-neutral-100")}>
            {facet && marks.tints && <Dot of={facet} />}
            <span className="min-w-0"><Words text={t.text} hidden={t.hidden} /></span>
            {t.weight !== 1 && <Weight of={t.weight} />}
          </span>
        );
      })}
    </span>
  );
}

const Weight = ({ of }: { of: number }) => <span className="shrink-0 text-[10px] tabular-nums text-amber-300">{formatWeight(of)}</span>;

/** Values, each behind the images that have it. */
function Groups({ groups, show = (v) => v, none = "Not used" }: { groups: readonly Group[]; show?: (v: string) => string; none?: string }) {
  return (
    <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-[13px]">
      {groups.map((g) => (
        <span key={g.on.join()} className="inline-flex min-w-0 max-w-full items-start gap-1.5">
          <span className="flex pt-px"><Letters on={g.on} /></span>
          <span className={cn("min-w-0 leading-5 tabular-nums [overflow-wrap:anywhere]", g.value === null || g.value === NONE ? "text-faint" : "text-neutral-100")}>
            {g.value === null ? "Not recorded" : g.value === NONE ? none : show(g.value)}
          </span>
        </span>
      ))}
    </span>
  );
}

const shownValue = (g: Group | undefined, show: (v: string) => string) =>
  !g || g.value === null ? "Not recorded" : g.value === NONE ? "Not used" : show(g.value);

/** The settings that differ. Two images: a column each, to read across. More:
 * each value behind the images that have it. */
function Changed({ rows, images }: { rows: readonly Row[]; images: number }) {
  const nameOf = useModelName();
  const showOf = (row: Row) => (v: string) => (v === UNSTATED ? UNKNOWN_STRENGTH : row.model ? nameOf(row.model, v) : v);
  const lora = (row: Row) => row.lora && <span className="block leading-5 text-neutral-300 [overflow-wrap:anywhere]">{nameOf("lora", row.lora)}</span>;
  if (images !== 2) {
    return (
      <dl aria-label="Settings that differ" className="space-y-2.5 px-4 py-4">
        {rows.map((row) => (
          <div key={row.key} className={LINE}>
            <dt className="text-muted">{row.label}</dt>
            <dd className="min-w-0 space-y-1">{lora(row)}<Groups groups={row.groups} show={showOf(row)} /></dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <table aria-label="Settings that differ" className="my-3 w-full table-fixed border-separate border-spacing-0 text-[13px] leading-5">
      <thead>
        <tr>
          <th className="w-[6.75rem]" aria-label="Setting" />
          {[0, 1].map((i) => <th key={i} scope="col" className="pb-1.5 pl-2.5 pr-3 text-left font-normal"><Letter at={i} /></th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="align-top [&>*]:border-t [&>*]:border-line/60 [&>*]:py-1.5">
            <th scope="row" className="pl-4 pr-2 text-left font-normal text-muted">
              {row.label}{lora(row)}
            </th>
            {[0, 1].map((i) => {
              const g = row.groups.find((x) => x.on.includes(i));
              return (
                <td key={i} className={cn("pl-2.5 pr-2 tabular-nums [overflow-wrap:anywhere]", i === 0 && "bg-brand-500/[0.07]",
                  !g || g.value === null || g.value === NONE ? "text-faint" : "text-neutral-50")}>
                  {shownValue(g, showOf(row))}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Settings with one value to them: the value alone. */
function Plain({ label, rows }: { label: string; rows: readonly Row[] }) {
  const nameOf = useModelName();
  return (
    <dl aria-label={label} className="space-y-1.5 pt-2.5">
      {rows.map((row) => {
        const value = row.groups[0].value!;
        return (
          <div key={row.key} className={LINE}>
            <dt className="text-muted">{row.label}</dt>
            <dd className="min-w-0 tabular-nums text-neutral-200 [overflow-wrap:anywhere]">
              {row.lora ? `${nameOf("lora", row.lora)} ${value === NONE ? "not used" : value === UNSTATED ? "(strength not recorded)" : value}` : row.model ? nameOf(row.model, value) : value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Terms({ label, diff }: { label: string; diff: TermDiff }) {
  if (!differs(diff) && !diff.shared.length) return null;
  return (
    <section aria-label={label} className="space-y-2.5 px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <h3 className={HEADING}>{label}</h3>
        <DotKey terms={diff.only.flatMap((o) => o.terms)} />
      </div>
      {diff.only.map(({ on, terms }) => (
        <div key={on.join()} className="space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-xs text-muted">Only in <Letters on={on} /></h4>
          <div className="flex"><TermRun terms={terms} /></div>
        </div>
      ))}
      {diff.weights.length > 0 && (
        <ul aria-label={`${label}, reweighted`} className="space-y-1.5 text-[13px]">
          {diff.weights.map((w) => (
            <li key={w.text} className="flex flex-wrap items-start gap-x-3 gap-y-1">
              <span className="leading-5 text-neutral-100 [overflow-wrap:anywhere]"><Words text={w.text} hidden={w.hidden} /></span>
              <Groups groups={w.groups} none="Not in it" />
            </li>
          ))}
        </ul>
      )}
      {diff.unknown.length > 0 && <Groups groups={[{ value: null, on: diff.unknown }]} />}
      {diff.shared.length > 0 && (
        <Disclosure size={13} headingClassName="gap-1 text-xs text-muted hover:text-neutral-100"
          heading={differs(diff) ? `${diff.shared.length} in common` : "No difference"}>
          <div className="flex pt-2"><TermRun terms={diff.shared} quiet /></div>
        </Disclosure>
      )}
    </section>
  );
}

/** How the images were made, by where that differs: the settings, then the
 * prompts, and what they have alike folded at the foot. */
export function RecipeDiff({ recipes }: { recipes: readonly (Recipe | null)[] }) {
  const table = useMemo(() => recipeTable(recipes), [recipes]);
  if (!recipes.some((r) => r?.recorded)) return <p className="px-4 py-4 text-sm text-muted">No generation data in these files.</p>;
  const alike = !table.partial.length && !table.changed.length && !differs(table.prompt) && !differs(table.negative);
  return (
    <div className="divide-y divide-line">
      {alike && <p className="px-4 py-4 text-sm text-muted">Made the same way.</p>}
      {table.changed.length > 0 && (
        <Changed rows={table.changed} images={recipes.length} />
      )}
      <Terms label="Prompt" diff={table.prompt} />
      <Terms label="Negative prompt" diff={table.negative} />
      {table.partial.map(({ on, rows }) => (
        <section key={on.join()} aria-label="Not recorded for every image" className="px-4 py-4">
          <h3 className={cn(HEADING, "flex items-center gap-1.5")}>Recorded only for <Letters on={on} /></h3>
          <Plain label="Recorded settings" rows={rows} />
        </section>
      ))}
      {table.same.length > 0 && (
        <Disclosure className="px-4 py-4" size={13} defaultOpen={alike} headingClassName="gap-1 text-[13px] font-medium text-neutral-200 hover:text-white" heading="Same settings">
          <Plain label="Same settings" rows={table.same} />
        </Disclosure>
      )}
    </div>
  );
}
