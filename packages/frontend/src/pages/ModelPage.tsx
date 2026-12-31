import { plural } from "@/lib/format";
import { useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Boxes, ExternalLink, Settings2, Wand2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/app/components/PageHeader";
import { Button, ButtonLink, Tooltip } from "@/components/ui";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useHeight } from "@/hooks/useHeight";
import { useAmbientTint } from "@/lib/ambient";
import { ambientPalette } from "@/lib/blurhash";
import { cn } from "@/lib/cn";
import { useImageGroups } from "@/features/images/hooks/useImageFeed";
import { galleryHref, DEFAULT_FILTERS, type Filters } from "@/features/images/lib/imageFilter";
import { term, termText } from "@/features/images/lib/query";
import { useToast } from "@/components/ui/Toasts";
import { useModelNames, useSetModelName } from "@/features/metadata/lib/modelNamesApi";
import { ckptKey, modelKey, stemOf } from "@/features/metadata/lib/modelNames";
import { RULES_SIGNATURES_KEY, useSignatures } from "@/features/metadata/lib/rules";
import { NO_FAMILY, groupWorkflows, putWorkflowName, type WorkflowFamily } from "@/features/metadata/lib/workflows";
import { WorkflowRules } from "@/features/metadata/components/WorkflowRules";
import { PinnableGallery } from "@/features/tags/components/stats/PinnableGallery";
import { generatorFor } from "@/features/generate/components/InGenerate";
import { SetBase } from "@/features/generate/components/models/BasePickers";
import { useFreshModels } from "@/features/generate/hooks/useFreshModels";
import { rowHeight } from "@/features/generate/components/models/Carousel";
import { BestImages } from "@/features/generate/components/models/BestImages";
import { UseInGenerate } from "@/features/generate/components/models/UseInGenerate";
import { CivitaiLink } from "@/features/civitai/components/CivitaiLink";
import { About } from "@/features/civitai/components/model/About";
import { ImagesLoading, PeopleImages, Showcase } from "@/features/civitai/components/model/VersionImages";
import { Compared, TriggerWords } from "@/features/civitai/components/model/VersionPanel";
import { VersionTabs } from "@/features/civitai/components/model/VersionTabs";
import { Maker, Metrics, OpenOnCivitai } from "@/features/civitai/components/parts";
import { civitaiHref, useCivitaiModel, useLinkOf, type CivitaiModel, type CivitaiVersion, type FromList } from "@/features/civitai/lib/civitai";
import { useModelName, useOriginalName } from "@/features/civitai/hooks/useModelName";
import { GoesWith, NoImages, useCompanions } from "@/features/generate/components/models/GoesWith";
import { CheckpointSettings, LoraSettings, WorkflowSettings } from "@/features/generate/components/models/ModelSettings";
import { Characters, Checkpoints, Details, Findings, Intro, LeftOut, Loras, MadeWith, UsedFor, UsedMost, Versions } from "@/features/generate/components/models/PageSections";
import { baseOf, loraBases } from "@/features/generate/lib/baseModels";
import { useComfyModels, useGenerators, useModelPage, useModelProfiles, type Generator } from "@/features/generate/lib/generate";
import { useDrafts, draftKey } from "@/features/generate/lib/profileDrafts";
import { testState } from "@/features/generate/lib/generatorRunBar";
import { modelHref, shownVersions, withoutCopies, type ModelPageKind } from "@/features/generate/lib/modelPage";

type Kind = "checkpoint" | "lora" | "embedding" | "workflow";
const BEST = 24;
const MAIN = "h-11 w-full";
const TABS: Record<Kind, { label: string; to: string }> = {
  checkpoint: { label: "Checkpoints", to: "/models" },
  lora: { label: "LoRAs", to: "/models?tab=loras" },
  embedding: { label: "Embeddings", to: "/models?tab=embeddings" },
  workflow: { label: "Workflows", to: "/models?tab=workflows" },
};

/** What a page is of: one of Generate's workflows or one found in the images
 * by the same address, a model by its file where it is installed. */
type Subject = { kind: ModelPageKind | null; title: string; file?: string; unsure?: boolean; gen?: Generator; family?: WorkflowFamily; families?: WorkflowFamily[]; ready: boolean };

function useSubject(kind: Kind, name: string): Subject {
  const { data: models, isPending: modelsPending } = useComfyModels();
  const { data: generators, isPending: generatorsPending } = useGenerators();
  const { data: sigs, isPending: sigsPending } = useSignatures({ enabled: kind === "workflow" });
  const families = useMemo(() => groupWorkflows(sigs ?? []), [sigs]);
  if (kind === "workflow") {
    const gen = generators?.find((g) => g._id === name);
    const source = gen?.source?.kind === "image" ? gen.source.family : null;
    const family = families.find((f) => f.id !== null && f.id === (gen ? source : name));
    return { kind: generatorsPending ? null : gen ? "workflow" : "family", title: gen?.name ?? family?.name ?? "Workflow", gen, family, families, ready: !generatorsPending && !sigsPending };
  }
  const match = kind === "lora" ? models?.matching.find((m) => m.stem === name) : undefined;
  // Two files of its name, and no telling which.
  const unsure = !!match && match.files.length > 1 && !match.name;
  const file = {
    checkpoint: () => [...(models?.checkpoints ?? []), ...(models?.diffusion_models ?? [])].find((n) => ckptKey(n) === ckptKey(name)),
    lora: () => (unsure ? undefined : (match?.name ?? models?.loras.find((n) => stemOf(n) === name))),
    embedding: () => models?.embeddings.find((n) => stemOf(n) === name),
  }[kind]();
  return { kind, title: stemOf(file ?? name), file, unsure, ready: !modelsPending };
}

/** The gallery's filter for its images. */
const filtersOf = (kind: ModelPageKind | null, id: string, name: string | null | undefined): Partial<Filters> => {
  if (kind === "checkpoint") return { model: name ?? undefined };
  if (kind === "workflow") return { generator: id };
  if (kind === "family") return { workflow: id };
  return { q: termText(term(kind === "lora" ? "lora" : "embedding", name ?? id)) };
};

/** An installed model or a workflow, by its address. */
export default function ModelPage({ kind = "checkpoint" }: { kind?: Kind }) {
  const { name = "" } = useParams();
  if (kind === "workflow" && name === NO_FAMILY) return <OtherWorkflows />;
  return <InstalledModel key={`${kind}:${name}`} kind={kind} name={name} />;
}

/** The rules shown, and which version's, both in the address. */
function useRulesView() {
  const [params, setParams] = useSearchParams();
  const put = (change: Record<string, string | null>) => setParams((p) => {
    for (const [k, v] of Object.entries(change)) if (v) p.set(k, v); else p.delete(k);
    return p;
  }, { replace: true });
  return { on: params.get("view") === "rules", sig: params.get("sig"), show: (on: boolean) => put({ view: on ? "rules" : null, sig: null }), pick: (sig: string) => put({ sig }) };
}

/** What the images were made with that has no workflow id: no workflow of its
 * own to have a page, only versions with rules. A version that has one after
 * all goes to its workflow's. */
function OtherWorkflows() {
  const { data: sigs, isPending } = useSignatures();
  const families = useMemo(() => groupWorkflows(sigs ?? []), [sigs]);
  const { sig, pick } = useRulesView();
  const of = families.find((f) => f.versions.some((v) => v.row.workflow_sig === sig));
  if (of?.id) return <Navigate replace to={`${modelHref("workflow", of.id)}?view=rules&sig=${encodeURIComponent(sig!)}`} />;
  const versions = families.find((f) => f.id === null)?.versions ?? [];
  const title = "Images without a workflow";
  return (
    <>
      <PageHeader title={versions.length || isPending ? title : "Models"} width="wide" />
      <div className="mx-auto max-w-screen-2xl px-4 py-6 md:px-6">
        <Breadcrumb tab={TABS.workflow} title={title} />
        {isPending ? <Skeleton className="h-96 w-full rounded-xl" />
          : versions.length ? <WorkflowRules versions={versions} sig={sig} onSig={pick} />
          : <EmptyState icon={Boxes} title="No such workflow" actions={<ButtonLink to={TABS.workflow.to}>Back to Models</ButtonLink>} />}
      </div>
    </>
  );
}

const Breadcrumb = ({ tab, title }: { tab: { label: string; to: string }; title: string }) => (
  <nav aria-label="Breadcrumb" className="mb-4 text-[13px] text-faint">
    <Link to={tab.to} className="text-muted hover:text-neutral-100">{tab.label}</Link>
    <span className="mx-1.5">/</span>
    <span aria-current="page">{title}</span>
  </nav>
);

/** The version of CivitAI's a model is; `pick` goes to another. */
type OfCivitai = { model: CivitaiModel; version: CivitaiVersion; pick: (version: number) => void };

/** The version an installed file is, once CivitAI answers. */
function useOfCivitai(kind: Kind, file: string | undefined, list: string): { of?: OfCivitai; waiting: boolean; linked?: string } {
  const link = useLinkOf(kind === "workflow" ? "checkpoint" : kind, kind === "workflow" ? undefined : file);
  const { data: model, isLoading } = useCivitaiModel(link?.model_id ?? 0);
  const navigate = useNavigate();
  const version = model?.versions.find((v) => v.id === link?.version_id);
  const pick = (v: number) => { if (v !== version?.id) void navigate(civitaiHref(model!.id, v), { replace: true, state: { list, direct: true } satisfies FromList }); };
  return { of: model && version && { model, version, pick }, waiting: isLoading, linked: link?.model_name };
}

/** One checkpoint, LoRA, embedding or workflow: its settings, what the
 * library made with it and for what, and every one of those images. One of
 * CivitAI's has its versions, images and words there too. */
export function InstalledModel({ kind, name, civitai, back }: { kind: Kind; name: string; /** Opened from CivitAI's side. */ civitai?: OfCivitai; back?: ComponentProps<typeof PageHeader>["back"] }) {
  useFreshModels();
  const { data: models } = useComfyModels();
  const subject = useSubject(kind, name);
  const { file, unsure, gen, family, families, ready } = subject;
  const { data: page, isError } = useModelPage(subject.kind, name);
  const { data: profiles } = useModelProfiles();
  const { data: generators } = useGenerators();
  const sidebarRef = useRef<HTMLDivElement>(null);
  const sidebarHeight = useHeight(sidebarRef, !!page && ready);

  // One that isn't installed goes by its images' spelling.
  const nameOf = useModelName();
  const originalOf = useOriginalName();
  const rename = useSetModelName(kind === "workflow" ? "lora" : kind, file ?? name);
  const { push } = useToast();
  const names = useModelNames().data;
  const saveName = (label: string | null) => rename.mutate(label, { onError: (e) => push(e.message, "error") });
  const spelled = file ?? page?.name ?? subject.title;
  const own = kind === "workflow" ? null : modelKey(kind, file ?? name);
  const renaming = names?.renaming?.find((r) => r.kind === kind && r.key === own);
  const filters: Filters = useMemo(() => ({ ...DEFAULT_FILTERS, ...filtersOf(subject.kind, name, page?.name) }), [subject.kind, page?.name, name]);
  // The best of each batch: a row of one prompt's says little.
  const top: Filters = useMemo(() => ({ ...filters, sort: "top" }), [filters]);
  const groups = useImageGroups(top, !!page?.images, BEST);
  const best = useMemo(() => (groups.isLoading ? undefined : withoutCopies(groups.items).slice(0, BEST)), [groups.isLoading, groups.items]);
  const tab = TABS[kind];
  const found = useOfCivitai(kind, civitai ? undefined : file, tab.to);
  const of = civitai ?? found.of;
  // Laid out for both sides from the start: nothing jumps once CivitAI answers.
  const joined = !!of || found.waiting;
  // Without a name of your own, CivitAI's: its versions are beside it.
  const theirName = joined ? (of?.model.name ?? found.linked) : undefined;
  const plain = kind === "workflow" ? subject.title : (theirName ?? originalOf(kind, spelled));
  // Yours may be its file's own name, over CivitAI's.
  const named = names?.names.some((n) => n.kind === kind && n.key.toLowerCase() === own?.toLowerCase());
  const title = named && kind !== "workflow" ? nameOf(kind, spelled) : plain;
  // Lit by its best image, as a character's page is by theirs.
  const light = (best?.[0] ?? of?.version.images[0])?.blurhash;
  useAmbientTint(useMemo(() => (light ? ambientPalette([light]) : []), [light]));
  // Generate's workflows load checkpoints alone: it has no settings there.
  const diffusion = kind === "checkpoint" && !!file && !models?.checkpoints.includes(file);
  // One of Generate's has the versions its images were made with, too.
  const versions = useMemo(() => {
    const made = new Set(page?.workflows.map((w) => w.sig));
    return kind !== "workflow" ? [] : (families ?? []).flatMap((f) => (f === family ? f.versions : gen ? f.versions.filter((v) => made.has(v.row.workflow_sig)) : []));
  }, [kind, families, family, gen, page?.workflows]);
  const view = useRulesView();
  const rules = view.on && versions.length > 0;
  const qc = useQueryClient();
  const nameWorkflow = (label: string | null) => void putWorkflowName(name, label ?? "")
    .then(() => qc.invalidateQueries({ queryKey: RULES_SIGNATURES_KEY }), (e: Error) => push(`Rename failed: ${e.message}`, "error"));
  const gone = kind === "workflow" && ready && !gen && !family;

  const bases = kind === "lora" ? loraBases(name, profiles) : kind === "checkpoint" ? [baseOf(file ?? null, profiles) ?? ""].filter(Boolean) : (gen?.bases ?? []);
  // With no images of its own, what it can be used with is listed.
  const companions = useCompanions(page && !page.images ? kind : null, name, bases);

  const editing = useDrafts().has(kind === "lora" ? draftKey("lora", name) : draftKey("checkpoint", file ?? name));
  let lead: ReactNode = null;
  if (diffusion) lead = of?.version.base && <span className="text-neutral-200">{of.version.base}</span>;
  else if (kind === "checkpoint" || kind === "lora") {
    lead = (
      <>
        {bases.length ? <span className="text-neutral-200">{bases.join(", ")}</span> : file && profiles && !editing ? <span className="inline-block"><SetBase kind={kind} file={kind === "lora" ? name : file} name={title} className="text-sm" /></span>
          : (file || unsure) && <span className="text-amber-300">Base model not set</span>}
        {!file && !unsure && `${bases.length ? " · " : ""}Not installed`}
      </>
    );
  } else if (kind === "embedding") lead = file ? null : "Not installed";
  else if (gen) lead = <span className="text-neutral-200">{gen.bases.join(", ") || "Any base model"}</span>;
  else if (family && page) {
    const n = shownVersions(family, page).length;
    lead = n ? plural(n, "version") : null;
  }

  // Its file has another name since: so has its page.
  const moved = kind !== "workflow" && ready && !file && !unsure && names?.renamed.find((r) => r.kind === kind && r.key === own);
  if (moved) return <Navigate replace to={`/models/${kind}s/${encodeURIComponent(moved.stem)}`} />;

  const main = kind === "workflow" ? <UseWorkflow gen={gen ?? generatorFor(generators, { family: family?.id })} family={family} /> : page && file && !diffusion ? <UseInGenerate kind={kind} file={file} page={page} />
    : unsure ? <Tooltip content="Choose its file first" bubble><span className="block"><Button variant="primary" className={MAIN} disabled><Wand2 size={17} /> Use in Generate</Button></span></Tooltip> : null;
  // More of its images than its row shows.
  const more = !!best && !!page && best.length < page.images;
  const theirs = joined && <Strip title="CivitAI">{of ? <Showcase model={of.model} version={of.version} strip /> : <Skeleton className={cn("w-full rounded-xl", rowHeight(true))} />}</Strip>;
  const said = of ? <div className="w-full space-y-8"><About model={of.model} version={of.version} /></div> : null;
  return (
    <>
      <PageHeader
        title={gone ? "Models" : title}
        width="wide"
        back={back ?? (joined ? { to: tab.to, label: "Models" } : undefined)}
        actions={
          <>
            {gen?.kind === "custom" && <ButtonLink size="sm" to={`/generate/workflows/${encodeURIComponent(gen._id)}`}><Settings2 size={14} /> Setup</ButtonLink>}
            {of && <OpenOnCivitai model={of.model} version={of.version} />}
            {!!page?.images && <ButtonLink size="sm" to={galleryHref(filters)}><ExternalLink size={14} /> Open in gallery</ButtonLink>}
          </>
        }
      />
      <div className="mx-auto max-w-screen-2xl px-4 py-6 md:px-6">
        {!gone && !joined && (
          <Breadcrumb tab={tab} title={title} />
        )}
        {isError || gone ? (
          <EmptyState icon={Boxes} title={gone ? "No such workflow" : "Couldn't load this model"} actions={<ButtonLink to={tab.to}>Back to Models</ButtonLink>} />
        ) : !page || !ready ? (
          <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-64" /><Skeleton className="h-[26rem] w-full rounded-xl sm:h-[clamp(26rem,64vh,42rem)]" /></div>
        ) : (
          <div className="space-y-5">
            <div>
            <Intro title={title} page={page} lead={lead} by={of?.model.creator && <Maker kind={of.model.kind} creator={of.model.creator} />}
              figures={of && <Metrics stats={of.model.stats} large />}
              rename={kind === "workflow" ? (family && !gen ? { label: "workflow", original: family.fallback, blank: !family.versions.some((v) => v.row.file_name), save: nameWorkflow } : undefined) : { original: plain, save: saveName }} />
            {renaming && <RenamingFile {...renaming} busy={rename.isPending} again={() => saveName(title)} />}
            {of ? <VersionTabs kind={of.model.kind} versions={of.model.versions} at={of.version} onPick={of.pick} /> : joined && <div className="mb-5 mt-3 h-14 border-b border-line" />}
            {versions.length > 0 && <Views rules={rules} unmapped={versions.reduce((n, v) => n + v.row.needs_mapping, 0)} onChange={view.show} />}
            </div>
            {rules ? <WorkflowRules versions={versions} sig={view.sig} onSig={view.pick} /> : <>
            {/* Laid out as a character's page: the panel over the right edge,
                the images flowing round it. */}
            <div className="relative flex flex-col gap-8" style={{ minHeight: sidebarHeight || undefined }}>
              {/* Everything sits beside a row too short to fill the width. */}
              {page.images > 0 ? <div className="flex min-w-0 flex-wrap gap-x-8 gap-y-6 lg:pr-[22rem]">
                {theirs}
                {joined ? <Strip title="Yours">{best?.length === 0 ? <p className="text-sm text-muted">No images to show</p> : <BestImages items={best} filters={top} context={title} strip />}</Strip> : <BestImages items={best} filters={top} context={title} />}
                {main && <div className="w-full lg:hidden">{main}</div>}
                <div className="min-w-0 flex-1 basis-80 space-y-8">
                  {/* What a negative prompt keeps out says nothing of what for. */}
                  {(!page.sides || page.sides.positive > page.sides.negative) && <UsedFor page={page} filters={filters} />}
                  {kind === "checkpoint" && <LeftOut name={name} filters={filters} />}
                  <Checkpoints page={page} />
                  {(kind === "checkpoint" || kind === "workflow") && <Loras page={page} />}
                  {kind !== "embedding" && <Characters page={page} lora={kind === "lora"} />}
                </div>
                {said}
              </div> : (
                <div className="flex min-w-0 flex-wrap gap-x-8 gap-y-6 lg:pr-[22rem]">
                  {theirs}
                  {joined ? <Strip title="Yours"><p className="text-sm text-muted">No images yet</p></Strip> : <NoImages />}
                  {main && <div className="w-full lg:hidden">{main}</div>}
                  {companions.length > 0 && <div className="min-w-0 flex-1 basis-80 space-y-8"><GoesWith rows={companions} /></div>}
                  {said}
                </div>
              )}
              <aside ref={sidebarRef} aria-label="Details" className="divide-y divide-line rounded-xl [&>section:last-child_ul]:rounded-b-xl border border-white/5 bg-surface shadow-panel lg:absolute lg:right-0 lg:top-0 lg:w-80">
                {main && <div className="hidden p-4 lg:block">{main}</div>}
                {kind === "lora" && <LoraSettings stem={name} file={file} />}
                {kind === "checkpoint" && file && <CheckpointSettings file={file} />}
                {of && <Compared page={page} version={of.version.id} />}
                {gen && <WorkflowSettings gen={gen} family={family} />}
                {kind !== "workflow" && file && <CivitaiLink key={file} kind={kind} file={file} version={of?.version} />}
                {of && <TriggerWords version={of.version} />}
                <Details page={page} />
                {family && !gen && <Versions family={family} page={page} />}
                <UsedMost page={page} file={kind === "checkpoint" && !diffusion ? file : undefined} />
                <Findings page={page} />
                <MadeWith page={page} filters={filters} workflow={kind === "workflow"} />
              </aside>
              {!joined && more && <PinnableGallery filters={filters} context={title} count={page.images} beside={sidebarRef} />}
            </div>
            {joined && <AllImages version={of?.version.id} yours={more ? page.images : 0} filters={filters} context={title} />}
            </>}
          </div>
        )}
      </div>
    </>
  );
}

/** A workflow's page, or its rules in place of it. */
function Views({ rules, unmapped, onChange }: { rules: boolean; unmapped: number; onChange: (rules: boolean) => void }) {
  return (
    <div role="tablist" aria-label="Workflow" className="mt-2 flex gap-6 border-b border-line">
      {[false, true].map((r) => (
        <button key={String(r)} type="button" role="tab" aria-selected={r === rules} onClick={() => { if (r !== rules) onChange(r); }}
          className={cn("-mb-px h-11 border-b-2 text-sm transition-colors", r === rules ? "border-brand-500 text-neutral-50" : "border-transparent text-muted hover:text-neutral-100")}>
          {r ? "Rules" : "Overview"}{r && unmapped > 0 && <span className="ml-1.5 text-xs tabular-nums text-amber-300">{unmapped.toLocaleString()} unmapped</span>}
        </button>
      ))}
    </div>
  );
}

/** One of the page's rows of images, and whose they are. */
const Strip = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="w-full min-w-0">
    <h2 className="mb-3 font-semibold text-neutral-100">{title}</h2>
    {children}
  </div>
);

/** Every image made with it: yours, or those on CivitAI. `yours`: how many
 * there are, past the ones in the row; `version`: once CivitAI answers. */
function AllImages({ version, yours, filters, context }: { version?: number; yours: number; filters: Filters; context: string }) {
  const [whose, setWhose] = useState<"yours" | "civitai">("yours");
  const heading = yours > 0 ? (
    <Segmented label="Whose images" value={whose} onChange={setWhose}
      options={[{ value: "yours", label: <>Yours <span className="tabular-nums text-muted">{yours.toLocaleString()}</span></> }, { value: "civitai", label: "CivitAI" }]} />
  ) : <h2 className="font-semibold text-neutral-100">On CivitAI</h2>;
  return yours > 0 && whose === "yours" ? <PinnableGallery filters={filters} context={context} count={yours} heading={heading} />
    : version ? <PeopleImages version={version} heading={heading} /> : <section aria-label="Images"><div className="mb-3 flex min-h-8 items-center">{heading}</div><ImagesLoading /></section>;
}

/** The file behind a new name: on its way to it, or why it kept the old one. */
function RenamingFile({ state, error, busy, again }: { state: string; error: string | null; busy: boolean; again: () => void }) {
  if (state !== "failed") return <p role="status" className="mt-2 text-sm text-muted">Renaming its file</p>;
  return (
    <div role="alert" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-amber-300">
      <span className="min-w-0 [overflow-wrap:anywhere]">Its file wasn't renamed{error && `: ${error}`}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={again}>Try again</Button>
    </div>
  );
}

/** The way into Generate: run it, or set up what only the images have. One
 * set up but not tested yet goes by its Setup. */
function UseWorkflow({ gen, family }: { gen: Generator | undefined; family: WorkflowFamily | undefined }) {
  const newest = family?.versions[family.versions.length - 1]?.row.sample_image_id;
  // The built-in is tested from Generate; the others from their setup.
  if (gen) return (testState(gen) === "ready" || gen.kind === "builtin") && <ButtonLink variant="primary" className={MAIN} to={`/generate?workflow=${encodeURIComponent(gen._id)}`}><Wand2 size={17} /> Use in Generate</ButtonLink>;
  return newest ? <ButtonLink variant="primary" className={MAIN} to={`/generate/workflows/new?image=${encodeURIComponent(newest)}`}><Wand2 size={17} /> Set up for Generate</ButtonLink> : null;
}
