import { plural } from "@/lib/format";
import { useMemo, useRef, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { Boxes, ExternalLink, Settings2, Wand2 } from "lucide-react";
import { PageHeader } from "@/app/components/PageHeader";
import { Button, ButtonLink, Tooltip } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { useHeight } from "@/hooks/useHeight";
import { useAmbientTint } from "@/lib/ambient";
import { ambientPalette } from "@/lib/blurhash";
import { useImageGroups } from "@/features/images/hooks/useImageFeed";
import { galleryHref, DEFAULT_FILTERS, type Filters } from "@/features/images/lib/imageFilter";
import { term, termText } from "@/features/images/lib/query";
import { useToast } from "@/components/ui/Toasts";
import { useModelNames, useSetModelName } from "@/features/metadata/lib/modelNamesApi";
import { ckptKey, modelKey, stemOf } from "@/features/metadata/lib/modelNames";
import { useSignatures } from "@/features/metadata/lib/rules";
import { groupWorkflows, type WorkflowFamily } from "@/features/metadata/lib/workflows";
import { PinnableGallery } from "@/features/tags/components/stats/PinnableGallery";
import { generatorFor } from "@/features/generate/components/InGenerate";
import { SetBase } from "@/features/generate/components/models/BasePickers";
import { useFreshModels } from "@/features/generate/hooks/useFreshModels";
import { BestImages } from "@/features/generate/components/models/BestImages";
import { UseInGenerate } from "@/features/generate/components/models/UseInGenerate";
import { CivitaiLink, OnCivitai } from "@/features/civitai/components/CivitaiLink";
import { useModelName, useOriginalName } from "@/features/civitai/hooks/useModelName";
import { GoesWith, NoImages, useCompanions } from "@/features/generate/components/models/GoesWith";
import { CheckpointSettings, LoraSettings, WorkflowSettings } from "@/features/generate/components/models/ModelSettings";
import { Characters, Checkpoints, Details, Findings, Intro, LeftOut, Loras, MadeWith, UsedFor, UsedMost, Versions } from "@/features/generate/components/models/PageSections";
import { baseOf, loraBases } from "@/features/generate/lib/baseModels";
import { useComfyModels, useGenerators, useModelPage, useModelProfiles, type Generator } from "@/features/generate/lib/generate";
import { useDrafts, draftKey } from "@/features/generate/lib/profileDrafts";
import { testState } from "@/features/generate/lib/generatorRunBar";
import { shownVersions, withoutCopies, type ModelPageKind } from "@/features/generate/lib/modelPage";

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
type Subject = { kind: ModelPageKind | null; title: string; file?: string; unsure?: boolean; gen?: Generator; family?: WorkflowFamily; ready: boolean };

function useSubject(kind: Kind, name: string): Subject {
  const { data: models, isPending: modelsPending } = useComfyModels();
  const { data: generators, isPending: generatorsPending } = useGenerators();
  const { data: sigs, isPending: sigsPending } = useSignatures({ enabled: kind === "workflow" });
  const families = useMemo(() => groupWorkflows(sigs ?? []), [sigs]);
  if (kind === "workflow") {
    const gen = generators?.find((g) => g._id === name);
    const source = gen?.source?.kind === "image" ? gen.source.family : null;
    const family = families.find((f) => f.id !== null && f.id === (gen ? source : name));
    return { kind: generatorsPending ? null : gen ? "workflow" : "family", title: gen?.name ?? family?.name ?? "Workflow", gen, family, ready: !generatorsPending && !sigsPending };
  }
  const match = kind === "lora" ? models?.matching.find((m) => m.stem === name) : undefined;
  // Two files of its name, and no telling which.
  const unsure = !!match && match.files.length > 1 && !match.name;
  const file = {
    checkpoint: () => models?.checkpoints.find((n) => ckptKey(n) === ckptKey(name)),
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

/** One checkpoint, LoRA, embedding or workflow: its settings, what the
 * library made with it and for what, and every one of those images. */
export default function ModelPage({ kind = "checkpoint" }: { kind?: Kind }) {
  const { name = "" } = useParams();
  useFreshModels();
  const { data: models } = useComfyModels();
  const subject = useSubject(kind, name);
  const { file, unsure, gen, family, ready } = subject;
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
  const own = kind === "workflow" ? null : modelKey(kind, file ?? name);
  const renaming = names?.renaming?.find((r) => r.kind === kind && r.key === own);
  const title = kind === "workflow" ? subject.title : nameOf(kind, file ?? page?.name ?? subject.title);
  const filters: Filters = useMemo(() => ({ ...DEFAULT_FILTERS, ...filtersOf(subject.kind, name, page?.name) }), [subject.kind, page?.name, name]);
  // The best of each batch: a row of one prompt's says little.
  const top: Filters = useMemo(() => ({ ...filters, sort: "top" }), [filters]);
  const groups = useImageGroups(top, !!page?.images, BEST);
  const best = useMemo(() => (groups.isLoading ? undefined : withoutCopies(groups.items).slice(0, BEST)), [groups.isLoading, groups.items]);
  // Lit by its best image, as a character's page is by theirs.
  const light = best?.[0]?.blurhash;
  useAmbientTint(useMemo(() => (light ? ambientPalette([light]) : []), [light]));
  const tab = TABS[kind];
  const diffusion = kind === "checkpoint" && !!models?.diffusion_models.some((n) => ckptKey(n) === ckptKey(name));
  const gone = kind === "workflow" && ready && !gen && !family;

  const bases = kind === "lora" ? loraBases(name, profiles) : kind === "checkpoint" ? [baseOf(file ?? null, profiles) ?? ""].filter(Boolean) : (gen?.bases ?? []);
  // With no images of its own, what it can be used with is listed.
  const companions = useCompanions(page && !page.images ? kind : null, name, bases);

  const editing = useDrafts().has(kind === "lora" ? draftKey("lora", name) : draftKey("checkpoint", file ?? name));
  let lead: ReactNode = null;
  if (kind === "checkpoint" || kind === "lora") {
    lead = (
      <>
        {bases.length ? <span className="text-neutral-200">{bases.join(", ")}</span> : file && profiles && !editing ? <span className="inline-block"><SetBase kind={kind} file={kind === "lora" ? name : file} name={title} className="text-sm" /></span>
          : (file || unsure) && <span className="text-amber-300">Base model not set</span>}
        {!file && !unsure && !diffusion && `${bases.length ? " · " : ""}Not installed`}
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

  const main = kind === "workflow" ? <UseWorkflow gen={gen ?? generatorFor(generators, { family: family?.id })} family={family} /> : page && file ? <UseInGenerate kind={kind} file={file} page={page} />
    : unsure ? <Tooltip content="Choose its file first" bubble><span className="block"><Button variant="primary" className={MAIN} disabled><Wand2 size={17} /> Use in Generate</Button></span></Tooltip> : null;
  return (
    <>
      <PageHeader
        title={gone ? "Models" : title}
        width="wide"
        actions={
          <>
            {gen?.kind === "custom" && <ButtonLink size="sm" to={`/generate/workflows/${encodeURIComponent(gen._id)}`}><Settings2 size={14} /> Setup</ButtonLink>}
            {kind !== "workflow" && file && <OnCivitai kind={kind} file={file} />}
            {!!page?.images && <ButtonLink size="sm" to={galleryHref(filters)}><ExternalLink size={14} /> Open in gallery</ButtonLink>}
          </>
        }
      />
      <div className="mx-auto max-w-screen-2xl px-4 py-6 md:px-6">
        {!gone && (
          <nav aria-label="Breadcrumb" className="mb-4 text-[13px] text-faint">
            <Link to={tab.to} className="text-muted hover:text-neutral-100">{tab.label}</Link>
            <span className="mx-1.5">/</span>
            <span aria-current="page">{title}</span>
          </nav>
        )}
        {isError || gone ? (
          <EmptyState icon={Boxes} title={gone ? "No such workflow" : "Couldn't load this model"} actions={<ButtonLink to={tab.to}>Back to Models</ButtonLink>} />
        ) : !page || !ready ? (
          <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-64" /><Skeleton className="h-[26rem] w-full rounded-xl sm:h-[clamp(26rem,64vh,42rem)]" /></div>
        ) : (
          <div className="space-y-5">
            <Intro title={title} page={page} lead={lead}
              rename={kind === "workflow" ? undefined : { original: originalOf(kind, file ?? page.name ?? name), save: saveName }} />
            {renaming && <RenamingFile {...renaming} busy={rename.isPending} again={() => saveName(title)} />}
            {/* Laid out as a character's page: the panel over the right edge,
                the images flowing round it. */}
            <div className="relative flex flex-col gap-8" style={{ minHeight: sidebarHeight || undefined }}>
              {/* Everything sits beside a row too short to fill the width. */}
              {page.images > 0 ? <div className="flex min-w-0 flex-wrap gap-x-8 gap-y-6 lg:pr-[22rem]">
                <BestImages items={best} filters={top} context={title} />
                {main && <div className="w-full lg:hidden">{main}</div>}
                <div className="min-w-0 flex-1 basis-80 space-y-8">
                  {/* What a negative prompt keeps out says nothing of what for. */}
                  {(!page.sides || page.sides.positive > page.sides.negative) && <UsedFor page={page} filters={filters} />}
                  {kind === "checkpoint" && <LeftOut name={name} filters={filters} />}
                  <Checkpoints page={page} />
                  {(kind === "checkpoint" || kind === "workflow") && <Loras page={page} />}
                  {kind !== "embedding" && <Characters page={page} lora={kind === "lora"} />}
                </div>
              </div> : (
                <div className="flex min-w-0 flex-wrap gap-x-8 gap-y-6 lg:pr-[22rem]">
                  <NoImages />
                  {main && <div className="w-full lg:hidden">{main}</div>}
                  {companions.length > 0 && <div className="min-w-0 flex-1 basis-80 space-y-8"><GoesWith rows={companions} /></div>}
                </div>
              )}
              <aside ref={sidebarRef} aria-label="Details" className="divide-y divide-line rounded-xl [&>section:last-child_ul]:rounded-b-xl border border-white/5 bg-surface shadow-panel lg:absolute lg:right-0 lg:top-0 lg:w-80">
                {main && <div className="hidden p-4 lg:block">{main}</div>}
                {kind === "lora" && <LoraSettings stem={name} file={file} />}
                {kind === "checkpoint" && file && <CheckpointSettings file={file} />}
                {gen && <WorkflowSettings gen={gen} family={family} />}
                {kind !== "workflow" && file && <CivitaiLink key={file} kind={kind} file={file} />}
                <Details page={page} />
                {family && !gen && <Versions family={family} page={page} />}
                <UsedMost page={page} file={kind === "checkpoint" ? file : undefined} />
                <Findings page={page} />
                <MadeWith page={page} filters={filters} workflow={kind === "workflow"} />
              </aside>
              {best && best.length < page.images && <PinnableGallery filters={filters} context={title} count={page.images} beside={sidebarRef} />}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

/** The file behind a new name: on its way to it, or why it kept the old one. */
function RenamingFile({ state, error, busy, again }: { state: string; error: string | null; busy: boolean; again: () => void }) {
  if (state !== "failed") return <p role="status" className="-mt-3 text-sm text-muted">Renaming its file</p>;
  return (
    <div role="alert" className="-mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-amber-300">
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
