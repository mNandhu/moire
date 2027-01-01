import { plural } from "@/lib/format";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Boxes, Pencil, Plus, RefreshCw, Search } from "lucide-react";
import { PageBody, PageHeader } from "@/app/components/PageHeader";
import { Button, ButtonLink, EmptyState, Input, Tooltip } from "@/components/ui";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { ApiError } from "@/lib/api";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useReturnScroll } from "@/hooks/useReturnScroll";
import { cn } from "@/lib/cn";
import { fuzzyRank } from "@/lib/fuzzy";
import { Catalogue } from "@/features/civitai/components/Catalogue";
import { useCivitaiOn, type CivitaiKind } from "@/features/civitai/lib/civitai";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import { useSignatures } from "@/features/metadata/lib/rules";
import { groupWorkflows } from "@/features/metadata/lib/workflows";
import { ImportWorkflows } from "@/features/metadata/components/ImportWorkflows";
import { SET_BASE, SetBase } from "@/features/generate/components/models/BasePickers";
import { WorkflowList } from "@/features/generate/components/models/WorkflowList";
import { DefaultsFields, ModelPanel } from "@/features/generate/components/models/ModelPanel";
import { StyleDialog } from "@/features/generate/components/StyleDialog";
import { draftOfStyle, missingOf } from "@/features/generate/lib/styles";
import { ModelTile, TILES } from "@/features/generate/components/models/ModelTile";
import { ComfyStatusLine } from "@/features/generate/components/ComfyStatusLine";
import { useFreshModels } from "@/features/generate/hooks/useFreshModels";
import { useProfileEdit } from "@/features/generate/hooks/useProfileEdit";
import { baseDefaults } from "@/features/generate/lib/baseModels";
import {
  STATUS_KEY,
  useComfyModels,
  useComfyStatus,
  useGenerators,
  useModelCovers,
  useModelProfiles,
  useStyles,
  type ModelCover,
  type ModelProfiles,
} from "@/features/generate/lib/generate";
import { modelHref } from "@/features/generate/lib/modelPage";
import { isChanged, useDrafts, draftKey } from "@/features/generate/lib/profileDrafts";

const TABS = [
  { id: "checkpoints", label: "Checkpoints" },
  { id: "loras", label: "LoRAs" },
  { id: "embeddings", label: "Embeddings" },
  { id: "workflows", label: "Workflows" },
  { id: "styles", label: "Styles" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const CIVITAI_KINDS: Record<Exclude<Tab, "workflows" | "styles">, CivitaiKind> = { checkpoints: "checkpoint", loras: "lora", embeddings: "embedding" };
const SOURCES = [{ value: "", label: "Installed" }, { value: "civitai", label: "CivitAI" }];

/** Filters beside the base models' own names. */
const ALL = "", UNSET = "unset", ABSENT = "absent";

/** One tile: what it is filed under, and the page it opens. */
type Item = {
  id: string;
  name: string;
  /** Under the name, before the image count. */
  line: string | null;
  /** Amber: something to settle. */
  todo?: string;
  /** Whose base model is to be set, right on the tile. */
  unset?: "checkpoint" | "lora";
  cover?: ModelCover;
  /** The filters it is listed under, All aside. */
  under: string[];
  /** Left out of All. */
  apart?: boolean;
  go: string;
};


/** Checkpoints, LoRAs, embeddings and workflows: what each works with, and
 * what Generate starts it on. */
export default function ModelsPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t.id === params.get("tab"))?.id ?? "checkpoints";
  const filter = params.get("show") ?? ALL;
  const opened = params.get("open");
  // The search is in the address too, so going back to the list finds it.
  const asked = params.get("q") ?? "";
  const [query, setQuery] = useState(asked);
  const settled = useDebouncedValue(query.trim(), 300);
  const put = (change: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(change)) if (v) p.set(k, v); else p.delete(k);
      return p;
    }, { replace: true });
  // Each only when its own side changed: what is being typed is never undone.
  // CivitAI's search sets its own. Not while a model just clicked is loading, which it would call off: the
  // address is that page's already, this one still shown.
  const { pathname } = useLocation();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (settled !== asked && window.location.pathname === pathname && params.get("from") !== "civitai") put({ q: settled || null }); }, [settled]);
  // Before this address is drawn: its scroll is kept under its own entry.
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    if (asked !== settled) setQuery(asked);
  }

  const { data: models, isPending } = useComfyModels();
  const { data: profiles } = useModelProfiles();
  const { data: covers } = useModelCovers();
  const { data: generators } = useGenerators();
  const { data: styles } = useStyles();
  const { data: sigs, isPending: sigsPending } = useSignatures({ enabled: tab === "workflows" });
  const drafts = useDrafts();
  const nameOf = useModelName();
  // CivitAI's own models, in place of the installed ones. It has no workflows.
  const civitai = useCivitaiOn();
  const browsing = !!civitai && params.get("from") === "civitai";
  const kind = tab === "workflows" || tab === "styles" ? null : CIVITAI_KINDS[tab];
  const { data: status } = useComfyStatus();
  const families = useMemo(() => groupWorkflows(sigs ?? []), [sigs]);

  const items: Item[] = useMemo(() => {
    const byUse = (a: Item, b: Item) => (b.cover?.images ?? 0) - (a.cover?.images ?? 0) || a.name.localeCompare(b.name);
    const based = (bases: string[]) => (bases.length ? { line: bases.join(", "), under: bases } : { line: null, todo: SET_BASE, under: [UNSET] });
    // What the images were made with and ComfyUI no longer has, once it said what it has.
    const told = !!models && [models.checkpoints, models.diffusion_models, models.loras, models.embeddings].some((l) => l.length > 0);
    const absent = (kind: "checkpoint" | "embedding", used: Record<string, ModelCover> | undefined, has: Set<string>) =>
      (told ? Object.entries(used ?? {}) : []).filter(([key, c]) => c.images > 0 && !has.has(ckptKey(key))).map(([key, cover]): Item => (
        { id: key, name: nameOf(kind, cover.name ?? key), go: modelHref(kind, key), line: "Not installed", cover, under: [ABSENT], apart: true })).sort(byUse);
    if (tab === "checkpoints") {
      const installed = models?.checkpoints ?? [];
      return [...installed.map((n): Item => {
        const base = profiles?.checkpoints.find((c) => c.name === n)?.base;
        return { id: n, name: nameOf("checkpoint", n), go: modelHref("checkpoint", n), cover: covers?.checkpoints[ckptKey(n)], ...based(base ? [base] : []), ...(base ? {} : { unset: "checkpoint" }) };
      }).sort(byUse), ...absent("checkpoint", covers?.checkpoints, new Set([...installed, ...(models?.diffusion_models ?? [])].map(ckptKey)))];
    }
    if (tab === "loras") {
      const stems = [...new Set((models?.loras ?? []).map(stemOf))];
      const gone = (told ? models.matching : []).filter((m) => !m.files.length);
      return [
        ...stems.map((s): Item => {
          const bases = profiles?.loras.find((l) => l.stem === s)?.bases ?? [];
          const unsure = models?.matching.some((m) => m.stem === s && m.files.length > 1 && !m.name);
          return { id: s, name: nameOf("lora", s), go: modelHref("lora", s), cover: covers?.loras[s], ...based(bases), ...(unsure ? { todo: "Choose its file" } : bases.length ? {} : { unset: "lora" }) };
        }).sort(byUse),
        ...gone.map((m): Item => ({ id: m.stem, name: nameOf("lora", m.stem), go: modelHref("lora", m.stem), line: "Not installed", cover: covers?.loras[m.stem], under: [ABSENT], apart: true })).sort(byUse),
      ];
    }
    if (tab === "embeddings") {
      const installed = models?.embeddings ?? [];
      return [
        ...installed.map((n): Item => ({ id: n, name: nameOf("embedding", n), go: modelHref("embedding", n), line: null, cover: covers?.embeddings[stemOf(n)], under: [] })).sort(byUse),
        ...absent("embedding", covers?.embeddings, new Set(installed.map(ckptKey))),
      ];
    }
    if (tab === "styles") {
      return (styles ?? []).map((s): Item => {
        const missing = missingOf(s, models);
        return { id: s._id, name: s.name, go: `?tab=styles&open=${encodeURIComponent(s._id)}`, line: nameOf("checkpoint", s.checkpoint),
          ...(missing.checkpoint || missing.loras.length ? { todo: "Not installed" } : {}), cover: { name: s.name, images: s.images, thumb_url: s.thumb_url }, under: [] };
      });
    }
    return [];
  }, [tab, models, profiles, covers, styles, nameOf]);

  // In the order the server lists base models, then what is left to do.
  const count = (u: string) => items.filter((i) => i.under.includes(u)).length;
  const filters = [...(profiles?.bases ?? []).map((b) => ({ id: b.name, label: b.name })), { id: UNSET, label: "No base model" }, { id: ABSENT, label: "Not installed" },
  ].map((f) => ({ ...f, n: count(f.id) })).filter((f) => f.n > 0);
  const at = filters.some((f) => f.id === filter) ? filter : ALL;
  const listed = items.filter((i) => (at === ALL ? !i.apart : i.under.includes(at)));
  const q = query.trim();
  const shown = q ? fuzzyRank(q, listed, (i) => `${i.name} ${i.line ?? ""} ${stemOf(i.id)}`, listed.length) : listed;
  const close = () => put({ open: null });
  // A base model's own defaults: offered while its checkpoints are listed.
  const base = tab === "checkpoints" && ![ALL, UNSET, ABSENT].includes(at) ? at : null;
  const switchTo = (from: string) => {
    setQuery("");
    setParams({ ...(from ? { from } : {}), ...(tab === "checkpoints" || (from && !kind) ? {} : { tab }) }, { replace: true });
  };
  const style = tab === "styles" ? styles?.find((s) => s._id === opened) : undefined;
  const loading = tab === "styles" ? !styles : tab === "workflows" ? !generators || sigsPending : isPending;
  const top = useReturnScroll(!browsing && !loading);

  return (
    <>
      <PageHeader title="Models" width="wide" long actions={<RefreshModels hidden={browsing} />}>
        <div className="flex min-w-0 items-center gap-5">
          {civitai && <Segmented label="Models from" className="max-lg:hidden lg:ml-3" value={browsing ? "civitai" : ""} options={SOURCES} onChange={switchTo} />}
          <div role="tablist" aria-label="Models" className="-my-3 flex min-w-0 gap-5 overflow-x-auto [scrollbar-width:none] max-sm:gap-3">
            {TABS.filter((t) => !browsing || (t.id !== "workflows" && t.id !== "styles")).map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
                onClick={() => { setQuery(""); setParams({ ...(browsing ? { from: "civitai", ...(params.get("base") ? { base: params.get("base")! } : {}) } : {}), ...(t.id === "checkpoints" ? {} : { tab: t.id }) }, { replace: true }); }}
                className={cn("h-11 shrink-0 border-b-2 text-sm transition-colors lg:h-16",
                  tab === t.id ? "border-brand-500 text-neutral-50" : "border-transparent text-muted hover:text-neutral-100")}>
                {t.label}
              </button>
            ))}
          </div>
          {!browsing && <SearchBox className="ml-auto w-44 max-lg:hidden xl:w-56" value={query} onChange={setQuery} label="Search models" />}
        </div>
      </PageHeader>
      <PageBody width="wide" className="pt-3">
        <div className="mb-3 flex items-center gap-3 lg:hidden">
          {civitai && <Segmented label="Models from" value={browsing ? "civitai" : ""} options={SOURCES} onChange={switchTo} />}
          {!browsing && <SearchBox className="flex-1" value={query} onChange={setQuery} label="Search models" />}
        </div>
        {browsing && kind ? <Catalogue key={kind} kind={kind} /> : <>
        {status?.configured && !status.connected && <div className="mb-3"><ComfyStatusLine /></div>}
        <div className="mb-3 flex min-h-8 empty:hidden flex-wrap items-center gap-x-5 gap-y-1 text-sm">
          {filters.length > 0 && [{ id: ALL, label: "All", n: items.filter((i) => !i.apart).length }, ...filters].map((f) => (
            <button key={f.id} type="button" aria-pressed={at === f.id} onClick={() => put({ show: f.id || null })}
              className={cn("transition-colors max-md:min-h-10 [@media(pointer:coarse)]:min-h-10", at === f.id ? "text-neutral-50" : f.id === UNSET ? "text-amber-300/80 hover:text-amber-200" : "text-muted hover:text-neutral-100")}>
              {f.label} <span className="ml-0.5 text-xs tabular-nums text-faint">{f.n}</span>
            </button>
          ))}
            {base && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => put({ open: `base:${base}` })}><Pencil size={13} /> {base} defaults</Button>}
            {tab === "workflows" && (
              <div className="ml-auto flex items-center gap-2">
                <ImportWorkflows />
                <ButtonLink size="sm" variant="ghost" to="/generate/workflows/new"><Plus size={14} /> Set up a workflow</ButtonLink>
              </div>
            )}
        </div>
        {loading && tab === "workflows" ? (
          <div className="space-y-2" aria-busy="true" aria-label="Loading">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : tab === "workflows" ? (
          <div ref={top}><WorkflowList generators={generators ?? []} families={families} covers={covers?.workflows} query={query} /></div>
        ) : loading ? (
          <div className={TILES} aria-busy="true" aria-label="Loading">
            {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-none" />)}
          </div>
        ) : shown.length ? (
          <div ref={top} className={TILES}>
            {shown.map((i) => {
              const changed = isChanged(drafts.get(draftKey(tab === "checkpoints" ? "checkpoint" : "lora", i.id)));
              const unset = profiles && !changed ? i.unset : undefined;
              return <ModelTile key={i.id} name={i.name} src={i.cover?.thumb_url} to={i.go}
                action={unset && <SetBase kind={unset} file={i.id} name={i.name} />}
                line={changed ? <span className="text-amber-300">Unsaved changes</span> : <>
                  {i.todo && <span className={cn("text-amber-300", unset && "invisible")}>{i.todo}</span>}
                  {i.todo ? " · " : i.line && `${i.line} · `}
                  {i.cover?.images ? plural(i.cover.images, "image") : "No images yet"}
                </>} />;
            })}
          </div>
        ) : q ? (
          <p className="py-10 text-center text-sm text-faint">No match</p>
        ) : (
          <EmptyState icon={Boxes} title={`No ${TABS.find((t) => t.id === tab)!.label.toLowerCase()} yet`}
            actions={tab === "styles" ? <ButtonLink to="/generate">Open Generate</ButtonLink> : <ButtonLink to="/settings?section=comfyui">ComfyUI settings</ButtonLink>} />
        )}
        </>}
      </PageBody>
      {base && opened === `base:${base}` && profiles && <BasePanel key={base} base={base} profiles={profiles} onClose={close} />}
      {style && <StyleDialog key={style._id} start={draftOfStyle(style)} style={style} useInGenerate onClose={close} />}
    </>
  );
}

function SearchBox({ className, value, onChange, label }: { className: string; value: string; label: string; onChange: (v: string) => void }) {
  return (
    <div className={cn("relative min-w-0", className)}>
      <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
      <Input className="h-8 pl-8 text-sm" value={value} placeholder={label} aria-label={label} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function RefreshModels({ hidden }: { hidden: boolean }) {
  const qc = useQueryClient();
  const { push } = useToast();
  const { isFetching, refetch } = useFreshModels();
  // CivitAI's list isn't ComfyUI's; what is installed is still asked for on opening it.
  if (hidden) return null;
  const onClick = async () => {
    const { error } = await refetch();
    if (error) {
      push(error instanceof ApiError && error.status === 503 ? "Couldn't reach ComfyUI" : error.message, "error");
      void qc.invalidateQueries({ queryKey: STATUS_KEY });
    }
  };
  return (
    <Tooltip content="Refresh models" bubble>
      <Button size="iconSm" variant="ghost" aria-label="Refresh models" disabled={isFetching} onClick={() => void onClick()}>
        <RefreshCw size={15} className={isFetching ? "animate-spin" : undefined} />
      </Button>
    </Tooltip>
  );
}

function BasePanel({ base, profiles, onClose }: { base: string; profiles: ModelProfiles; onClose: () => void }) {
  const { data: models } = useComfyModels();
  const edit = useProfileEdit("base", base);
  return (
    <ModelPanel name={`${base} defaults`} onClose={onClose}>
      <DefaultsFields value={baseDefaults(base, profiles)} models={models} onPatch={edit} />
    </ModelPanel>
  );
}
