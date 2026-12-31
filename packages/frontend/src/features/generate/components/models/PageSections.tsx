import { plural } from "@/lib/format";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Tooltip } from "@/components/ui";
import { cn } from "@/lib/cn";
import { InlineRename } from "@/components/ui/InlineRename";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { characterHref, displayName } from "@/features/characters/lib/character";
import { useCharacters } from "@/features/characters/lib/queries";
import { galleryHref, type Filters } from "@/features/images/lib/imageFilter";
import { allOf, term, type Term } from "@/features/images/lib/query";
import { useDropped } from "@/features/llm/lib/adviceApi";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { formatUsedRange, type WorkflowFamily, rulesHref } from "@/features/metadata/lib/workflows";
import { MonthChart } from "@/features/tags/components/stats/MonthChart";
import { useTagWorkflows } from "@/features/tags/hooks/useTagWorkflows";
import { useBoilerplate } from "@/features/tags/lib/settingsQueries";
import { chartMonths, recentMonths } from "@/features/tags/lib/tagBrowse";
import { formatTag } from "@/features/tags/lib/tags";
import { useSaveProfile } from "../../hooks/useProfileEdit";
import { defaultsOf } from "../../lib/baseModels";
import { useComfyModels, useGenerators, useModelCovers, useModelProfiles, useRecipe, type ModelPageData } from "../../lib/generate";
import { modelHref, shareText, shownVersions } from "../../lib/modelPage";
import { changeDraft, setDraft, useDrafts, draftKey } from "../../lib/profileDrafts";
import { SETTING, valueText } from "../../lib/runs";
import { samplingLabel } from "../../lib/sampling";
import { Breakable, Cover } from "./ModelTile";
import { PanelSection, Row, Rows } from "./PanelSection";
import { StrengthChart } from "./StrengthChart";

const TAGS = 14;

export const Heading = ({ children }: { children: ReactNode }) => <h2 className="mb-2 text-2xs uppercase tracking-wider text-faint">{children}</h2>;

/** Its name, large, and what there is of it. `figures`: beside
 * the name; `by`: who made it. */
export function Intro({ title, page, lead, figures, by, rename }: { title: string; page: ModelPageData; lead: ReactNode; figures?: ReactNode; by?: ReactNode; rename?: { original: string; /** What it is, when not a model. */ label?: string; /** `original` is no name, only a stand-in. */ blank?: boolean; save: (label: string | null) => void } }) {
  const { average } = page.scored;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
      <h2 className="min-w-0 text-3xl font-semibold leading-tight tracking-tight text-neutral-50 [overflow-wrap:anywhere]">
        {rename ? <InlineRename value={title} label={rename.label ?? "model"} from={rename.blank && title === rename.original ? "" : undefined} view={<Breakable name={title} />} iconSize={16}
          reset={title !== rename.original ? { label: `Back to ${rename.original}`, onReset: () => rename.save(null) } : null}
          onCommit={(name) => { if (name !== title && (name || title !== rename.original)) rename.save(name && name !== rename.original ? name : null); }} /> : <Breakable name={title} />}
      </h2>
      {figures}
      </div>
      <p className={cn("text-sm tabular-nums text-muted", by ? "mt-2 flex flex-wrap items-center gap-x-2" : "mt-1")}>
        {by}{!!by && (!!lead || page.images > 0) && <span aria-hidden>·</span>}
        <span>
        {lead}{!!lead && page.images > 0 && " · "}
        {page.images > 0 && plural(page.images, "image")}
        {average != null && ` · ★ ${average.toFixed(1)}`}
        </span>
      </p>
    </div>
  );
}

/** What its images say of it, over when they were made. */
export function Details({ page }: { page: ModelPageData }) {
  const { strength, scored, sides } = page;
  if (!page.images) return null;
  const range = formatUsedRange(page.first, page.last);
  return (
    <PanelSection title="Details">
      <Rows>
        {scored.average != null
          ? <Row label="Score">★ {scored.average.toFixed(1)} <Dim>{scored.count.toLocaleString()} scored</Dim></Row>
          : scored.count > 0 && <Row label="Scored">{plural(scored.count, "image")}</Row>}
        {sides && sides.positive > 0 && <Row label="Positive prompt">{plural(sides.positive, "image")}</Row>}
        {sides && sides.negative > 0 && <Row label="Negative prompt">{plural(sides.negative, "image")}</Row>}
        {strength && <Row label="Strength">{strength.usual}{strength.values.length > 1 && <Dim> from {strength.values[0].value} to {strength.values[strength.values.length - 1].value}</Dim>}</Row>}
        <Row label="Prompts">{page.prompts.toLocaleString()}</Row>
        {range && <Row label="Used">{range}</Row>}
      </Rows>
      {strength && strength.values.length > 2 && <div className="border-t border-line p-4"><StrengthChart strength={strength} /></div>}
      {recentMonths(page.months, chartMonths(page.first)).some((m) => m.count) && (
        <div className="border-t border-line p-4"><MonthChart first={page.first} months={page.months} /></div>
      )}
    </PanelSection>
  );
}

/** The samplings used most. `file`: a checkpoint's, to make the first its
 * default. */
export function UsedMost({ page, file }: { page: ModelPageData; file?: string }) {
  const s = page.settings;
  // An embedding has no say in the sampling.
  if (!s || page.sides) return null;
  return (
    <PanelSection title="Used most" action={file && <MakeDefault file={file} settings={s.rows[0]} />}>
      <Rows>
        {s.rows.map((r, i) => (
          <Row key={i} label={<span className="text-neutral-100">{samplingLabel({ ...(r.sampler ? { sampler: r.sampler } : {}), steps: r.steps, ...(r.cfg != null ? { cfg: r.cfg } : {}) })}</span>}>
            <Dim>{r.scored.average != null && `★ ${r.scored.average.toFixed(1)} · `}{shareText(r.count / s.of)}</Dim>
          </Row>
        ))}
      </Rows>
    </PanelSection>
  );
}

const Dim = ({ children }: { children: ReactNode }) => <span className="text-xs text-muted">{children}</span>;

/** What was used most as what Generate starts on, while it isn't. */
function MakeDefault({ file, settings }: { file: string; settings: NonNullable<ModelPageData["settings"]>["rows"][number] }) {
  const { data: profiles } = useModelProfiles();
  const { data: models } = useComfyModels();
  const save = useSaveProfile("checkpoint", file);
  const key = draftKey("checkpoint", file);
  const draft = useDrafts().get(key);
  const now = defaultsOf(file, profiles);
  // A sampler another program names its own way isn't one to start on.
  const sampler = settings.sampler && models?.samplers?.includes(settings.sampler) ? settings.sampler : undefined;
  const want = { steps: settings.steps, ...(settings.cfg != null ? { cfg: settings.cfg } : {}), ...(sampler ? { sampler } : {}) };
  if (!profiles || Object.entries(want).every(([k, v]) => now[k as keyof typeof now] === v)) return null;
  return (
    <button type="button" onClick={() => {
      // While its settings are being edited, one more change to save with them.
      if (draft) setDraft(key, changeDraft(draft, want, profiles.checkpoints.find((c) => c.name === file)));
      else void save(want);
    }} className="shrink-0 px-1 text-xs text-brand-300 hover:text-brand-200">Make default</button>
  );
}

/** The gallery on this model's images that also match `t`. */
const within = (filters: Filters, t: Term) => galleryHref({ ...filters, q: allOf(filters.q, t) });

/** The tags its prompts have more than the rest of the library's. */
export function UsedFor({ page, filters }: { page: ModelPageData; filters: Filters }) {
  const isBoilerplate = useBoilerplate();
  const tags = page.tags.filter((t) => !isBoilerplate(t.tag)).slice(0, TAGS);
  if (!tags.length) return null;
  return (
    <section>
      <Heading>Used for</Heading>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-x-8">
        {tags.map((t) => (
          <li key={t.tag}>
            <Tooltip content={`On ${t.prompts.toLocaleString()} of ${plural(page.prompts, "prompt")}, ${shareText(t.rest)} in the rest of your library`} bubble className="w-full">
              <Link to={within(filters, term("tag", t.tag))} className="group grid w-full grid-cols-[minmax(0,1fr)_6rem_2.5rem] items-center gap-3 py-1 text-sm">
                <span className="truncate text-neutral-200 group-hover:text-white">{formatTag(t.tag)}</span>
                <span className="relative h-1 bg-line" aria-hidden>
                  <span className="absolute inset-y-0 left-0 bg-brand-400" style={{ width: `${t.share * 100}%` }} />
                  <span className="absolute -inset-y-1 w-px bg-neutral-300" style={{ left: `${t.rest * 100}%` }} />
                </span>
                <span className="text-right text-xs tabular-nums text-muted">{shareText(t.share)}</span>
              </Link>
            </Tooltip>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The tags it often doesn't draw when asked, though others do. */
export function LeftOut({ name, filters }: { name: string; filters: Filters }) {
  const { data } = useDropped(name, true);
  if (!data?.length) return null;
  return (
    <section>
      <Heading>Often left out</Heading>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
        {data.slice(0, 12).map((t) => (
          <li key={t.tag}>
            <Tooltip content={`Drawn on ${shareText(t.drawn ?? t.rate)} of the ${plural(t.n, "image")} that asked for it`} bubble>
              <Link to={within(filters, term("tag", t.tag))} className="text-neutral-200 hover:text-white">
                {formatTag(t.tag)} <span className="text-xs tabular-nums text-faint">{shareText(t.drawn ?? t.rate)}</span>
              </Link>
            </Tooltip>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A model used along with this one: its picture, name and numbers. */
export function ModelRow({ to, src, name, detail, count }: { to: string; src?: string | null; name: string; detail: ReactNode; count: number }) {
  return (
    <li>
      <Link to={to} className="group flex items-center gap-3 py-1.5">
        <span className="h-12 w-10 shrink-0 overflow-hidden rounded bg-surface">{src && <Cover src={src} />}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-neutral-100 group-hover:text-white">{name}</span>
          <span className="flex items-center gap-2 text-xs tabular-nums text-faint">{plural(count, "image")}{detail}</span>
        </span>
      </Link>
    </li>
  );
}

export const ModelRows = ({ children }: { children: ReactNode }) => <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-x-8">{children}</ul>;

export function Checkpoints({ page }: { page: ModelPageData }) {
  const nameOf = useModelName();
  const { data: covers } = useModelCovers();
  if (!page.checkpoints.length) return null;
  return (
    <section>
      <Heading>Checkpoints</Heading>
      <ModelRows>
        {page.checkpoints.map((c) => (
          <ModelRow key={c.key} to={modelHref("checkpoint", c.key)} src={covers?.checkpoints[c.key]?.thumb_url} name={nameOf("checkpoint", c.name)} count={c.count}
            detail={<>{c.strength != null && <span>at {c.strength}</span>}{c.scored.average != null && <span>★ {c.scored.average.toFixed(1)}</span>}</>} />
        ))}
      </ModelRows>
    </section>
  );
}

export function Loras({ page }: { page: ModelPageData }) {
  const nameOf = useModelName();
  const { data: covers } = useModelCovers();
  if (!page.loras.length) return null;
  return (
    <section>
      <Heading>LoRAs</Heading>
      <ModelRows>
        {page.loras.map((l) => (
          <ModelRow key={l.name} to={modelHref("lora", l.name)} src={covers?.loras[stemOf(l.name)]?.thumb_url} name={nameOf("lora", l.name)} count={l.count}
            detail={l.strength != null && <span>at {l.strength}</span>} />
        ))}
      </ModelRows>
    </section>
  );
}

export function Characters({ page, lora }: { page: ModelPageData; lora: boolean }) {
  const { data: everyone } = useCharacters();
  const byTag = useMemo(() => new Map((everyone ?? []).map((e) => [e.tag, e])), [everyone]);
  // Whose LoRA it is: the recipe of the one it is used for most says.
  const { data: recipe } = useRecipe(lora ? (page.characters[0]?.tag ?? null) : null);
  const own = recipe?.loras.some((l) => l.stem === page.key) ? recipe.tag : null;
  if (!page.characters.length) return null;
  return (
    <section>
      <Heading>Characters</Heading>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-x-2 gap-y-3">
        {page.characters.map((c) => {
          const who = byTag.get(c.tag);
          return (
            <li key={c.tag}>
              <Link to={characterHref(c.tag)} className="group flex flex-col items-center gap-1 text-center">
                <CharacterAvatar src={who?.thumb_url} face={who?.face ?? null} focus={who?.focus ?? null} aspect={who?.aspect ?? null}
                  className="h-14 w-14 ring-1 ring-line group-hover:ring-brand-300" />
                <span className="line-clamp-2 w-full break-words text-2xs leading-tight text-neutral-200">{displayName({ tag: c.tag, name: who?.name }).name}</span>
                <span className="text-2xs tabular-nums text-faint">{c.tag === own ? "Their LoRA" : plural(c.prompts, "prompt")}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What was picked in its calibrations. */
export function Findings({ page }: { page: ModelPageData }) {
  const nameOf = useModelName();
  const { data: generators } = useGenerators();
  if (!page.findings.length) return null;
  return (
    <PanelSection title="Calibrated">
      <Rows>
        {page.findings.map((f) => (
          <Row key={`${f.workflow}:${f.setting}`} label={<span className="tabular-nums text-neutral-100">{SETTING[f.setting]} {valueText(f.value, nameOf)}</span>}>
            <Dim>{generators?.find((g) => g._id === f.workflow)?.name}</Dim>
          </Row>
        ))}
      </Rows>
    </PanelSection>
  );
}

/** The workflows (not of a workflow's own page) and embeddings its images
 * were made with, and each one's share of them. */
export function MadeWith({ page, filters, workflow }: { page: ModelPageData; filters: Filters; workflow: boolean }) {
  const nameOf = useModelName();
  const workflows = useTagWorkflows(page.workflows);
  const href = (f: Partial<Filters>) => {
    const id = f.generator ?? f.workflow;
    return id ? modelHref("workflow", id) : galleryHref({ ...filters, ...f });
  };
  const share = (n: number) => shareText(n / (page.images || 1));
  return (
    <>
      {!workflow && <LinkList title="Workflows" rows={workflows.map((w) => ({ name: w.name, detail: share(w.count), to: href(w.filter) }))} />}
      <LinkList title="Embeddings" rows={page.embeddings.map((e) => ({ name: nameOf("embedding", e.name), detail: share(e.count), to: modelHref("embedding", e.name) }))} />
    </>
  );
}

const LISTED = 6;

function LinkList({ title, rows }: { title: string; rows: { name: string; detail: string; to: string; under?: ReactNode }[] }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  return (
    <PanelSection title={title}>
      <ul className="divide-y divide-line overflow-hidden text-sm">
        {(all ? rows : rows.slice(0, LISTED)).map((r) => (
          <li key={r.to}>
            <Link to={r.to} className="group block px-4 py-2.5 hover:bg-white/[0.03]">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-neutral-200 group-hover:text-white">{r.name}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted">{r.detail}</span>
              </span>
              {r.under && <span className="block truncate text-xs text-faint">{r.under}</span>}
            </Link>
          </li>
        ))}
        {rows.length > LISTED && !all && (
          <li><button type="button" onClick={() => setAll(true)} className="w-full px-4 py-2.5 text-left text-muted hover:text-neutral-100">Show all {rows.length}</button></li>
        )}
      </ul>
    </PanelSection>
  );
}

/** A workflow's versions, each opening its rules. */
export function Versions({ family, page }: { family: WorkflowFamily; page: ModelPageData }) {
  return (
    <LinkList title="Versions" rows={shownVersions(family, page).map(({ version: v, count }) => {
      const said = [v.note, v.file].filter(Boolean).join(" · ");
      const unmapped = v.row.needs_mapping;
      return {
        name: v.title, detail: plural(count, "image"), to: rulesHref(family.id, v.row.workflow_sig),
        under: (said || unmapped > 0) && <>{said}{unmapped > 0 && <span className="text-amber-300">{said && " · "}{unmapped.toLocaleString()} unmapped</span>}</>,
      };
    })} />
  );
}
