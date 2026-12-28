import { useMemo } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Boxes } from "lucide-react";
import { PageHeader } from "@/app/components/PageHeader";
import { ButtonLink, EmptyState } from "@/components/ui";
import { Skeleton } from "@/components/ui/Skeleton";
import { isNotFound, errorText } from "@/lib/api";
import { useAmbientTint } from "@/lib/ambient";
import { ambientPalette } from "@/lib/blurhash";
import { catalogueHref, useCivitaiModel, useCivitaiOn, useLinks, type CivitaiModel, type CivitaiVersion, type FromList } from "@/features/civitai/lib/civitai";
import { Maker, Metrics, OpenOnCivitai } from "@/features/civitai/components/parts";
import { LinkingBar, LinkVersion } from "@/features/civitai/components/Linking";
import { useLinking } from "@/features/civitai/hooks/useLinking";
import { About } from "@/features/civitai/components/model/About";
import { PeopleImages, Showcase } from "@/features/civitai/components/model/VersionImages";
import { TriggerWords, VersionDetails, day } from "@/features/civitai/components/model/VersionPanel";
import { VersionTabs } from "@/features/civitai/components/model/VersionTabs";
import { DownloadModel } from "@/features/civitai/components/DownloadModel";
import { useDownloads } from "@/features/generate/lib/downloads";
import { nameIn } from "@/features/generate/lib/modelPage";
import { InstalledModel } from "./ModelPage";

/** One of CivitAI's models: a version at a time, its images, what its maker
 * says of it, and what people made with it. */
export default function CivitaiModelPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const on = useCivitaiOn();
  useLinks();
  const { data: model, error } = useCivitaiModel(id, on);
  const wanted = Number(params.get("version"));
  const version = model?.versions.find((v) => v.id === wanted) ?? model?.versions[0];
  const kind = model?.kind ?? "checkpoint";
  const linking = useLinking();
  // Opened from the list, it leads back to it: the search and how far down.
  const from = useLocation().state as FromList | null;
  const navigate = useNavigate();
  const back = from?.list ?? catalogueHref(kind);
  const goBack = (e: React.MouseEvent) => {
    if (!from?.list || from.direct || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void navigate(-1);
  };
  const pick = (v: number) => setParams((p) => { p.set("version", String(v)); return p; }, { replace: true, state: from });
  const way = { to: back, label: "Models", onClick: goBack };
  // An installed version's page is that model's own, wherever it is opened.
  if (model?.kind && version?.file && !linking) return <InstalledModel key={version.id} kind={model.kind} name={nameIn(model.kind, version.file)} civitai={{ model, version, pick }} back={way} />;
  return (
    <>
      <PageHeader title={model?.name ?? "CivitAI"} width="wide" back={way}
        actions={model && <OpenOnCivitai model={model} version={version} />} />
      <div className="mx-auto max-w-screen-2xl px-4 py-6 md:px-6">
        {on === false ? <EmptyState icon={Boxes} title="CivitAI is turned off" actions={<ButtonLink to="/settings?section=comfyui#civitai">CivitAI settings</ButtonLink>} />
          : error ? <EmptyState icon={Boxes} title={isNotFound(error) ? "CivitAI no longer has this model" : errorText(error)} actions={<ButtonLink to={back}>Back to CivitAI</ButtonLink>} />
          : !model ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-8 w-64" /><Skeleton className="h-[26rem] w-full rounded-xl sm:h-[clamp(26rem,64vh,42rem)]" /></div>
          : (
            <>
              <LinkingBar />
              <Intro model={model} version={version} />
              {version ? <>
                <VersionTabs kind={model.kind} versions={model.versions} at={version} onPick={pick} />
                <Version key={version.id} model={model} version={version} />
              </> : <EmptyState icon={Boxes} title="No versions to show" />}
            </>
          )}
      </div>
    </>
  );
}

function Intro({ model, version }: { model: CivitaiModel; version?: CivitaiVersion }) {
  const newest = model.versions.map((v) => v.published).filter((d): d is string => !!d).sort().pop();
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <h2 className="text-3xl font-semibold leading-tight tracking-tight text-neutral-50 [overflow-wrap:anywhere]">{model.name}</h2>
        <Metrics stats={model.stats} large />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted">
        {[model.creator && <Maker key="by" kind={model.kind} creator={model.creator} />, version?.base, newest && `Updated ${day(newest)}`]
          .filter(Boolean).map((part, i) => <span key={i} className="inline-flex items-center gap-2">{i > 0 && <span aria-hidden>·</span>}{part}</span>)}
      </p>
    </div>
  );
}

function Version({ model, version }: { model: CivitaiModel; version: CivitaiVersion }) {
  const { file } = version;
  const downloads = useDownloads(!file);
  // Lit by its first image, as an installed model's page is.
  const light = version.images[0]?.blurhash;
  useAmbientTint(useMemo(() => (light ? ambientPalette([light]) : []), [light]));
  const linking = useLinking();
  const main = !model.kind ? null
    : linking?.kind === model.kind ? <LinkVersion target={linking} version={version.id} />
    : version.save_as ? <DownloadModel key={version.id} kind={model.kind} version={version} file={version.save_as} download={downloads?.find((d) => d.version_id === version.id)} />
    : null;
  return (
    <>
      <div className="flex flex-col gap-8 lg:flex-row">
        <div className="min-w-0 flex-1 space-y-8">
          <Showcase model={model} version={version} />
          {main && <div className="lg:hidden">{main}</div>}
          <About model={model} version={version} />
        </div>
        <aside aria-label="Details" className="h-max divide-y divide-line rounded-xl border border-white/5 bg-surface shadow-panel lg:w-80 lg:shrink-0">
          {main && <div className="hidden p-4 lg:block">{main}</div>}
          <VersionDetails version={version} />
          <TriggerWords version={version} />
        </aside>
      </div>
      <div className="mt-9"><PeopleImages version={version.id} /></div>
    </>
  );
}
