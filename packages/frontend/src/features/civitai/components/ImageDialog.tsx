import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Boxes, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, X } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { Dialog } from "@/components/ui/Dialog";
import { useCopy } from "@/hooks/useCopy";
import { useSwipe } from "@/hooks/useSwipe";
import { PromptBlock } from "@/features/images/components/viewer/GenPanel";
import { civitaiHref, useVersions, type CivitaiImage, type CivitaiResource, type VersionInfo } from "../lib/civitai";
import { DownloadSize, Reactions } from "./parts";
import { TakeImage } from "./TakeImage";

/** One of the images made with a model: large, with the prompt, models and
 * settings it says it was made with. */
export function ImageDialog({ image, version, first, last, onClose, onStep }: { image: CivitaiImage; version: number; first?: boolean; last?: boolean; onClose: () => void; onStep: (by: 1 | -1) => void }) {
  const copy = useCopy();
  const swipe = useSwipe(() => onStep(1), () => onStep(-1));
  const ids = image.resources.flatMap((r) => r.version_id ?? []);
  const { data: versions } = useVersions(ids);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!by || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      onStep(by);
    };
    // The dialog lets no key past it.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onStep]);
  const { sampler, steps, cfg, seed } = image.settings;
  const rows: [string, ReactNode][] = [["Sampler", sampler], ["Steps", steps], ["CFG", cfg], ["Seed", seed], ["Size", image.width && image.height ? `${image.width} × ${image.height}` : null]];
  return (
    <Dialog open onClose={onClose} placement="full" ariaLabel="CivitAI image">
      <div className="flex h-full min-h-0 flex-col md:flex-row">
        <div {...swipe} className="relative grid min-h-0 flex-1 place-items-center overflow-hidden bg-canvas max-md:h-[55vh] max-md:flex-none">
          <img key={image.id} src={image.url} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-contain" style={{ background: `center/contain no-repeat url(${JSON.stringify(image.thumb)})` }} />
          {!first && <Step label="Previous image" className="left-2" onClick={() => onStep(-1)}><ChevronLeft size={22} /></Step>}
          {!last && <Step label="Next image" className="right-2" onClick={() => onStep(1)}><ChevronRight size={22} /></Step>}
        </div>
        <aside aria-label="Details" className="min-h-0 shrink-0 divide-y divide-line overflow-y-auto border-line bg-surface max-md:flex-1 md:w-96 md:border-l">
          <div className="flex h-12 items-center justify-between gap-3 pl-4 pr-2 text-sm text-muted">
            <span className="min-w-0 truncate">{image.by}</span>
            <span className="flex shrink-0 items-center gap-1">
              <Reactions likes={image.likes} hearts={image.hearts} />
              <Tooltip content="Open on CivitAI" bubble><a href={image.page} target="_blank" rel="noopener noreferrer" aria-label="Open on CivitAI" className="grid h-8 w-8 place-items-center rounded-lg hover:bg-raised hover:text-neutral-100"><ExternalLink size={15} /></a></Tooltip>
              <Button size="iconSm" variant="ghost" aria-label="Close" onClick={onClose}><X size={17} /></Button>
            </span>
          </div>
          <TakeImage image={image} version={version} />
          {image.resources.length > 0 && (
            <Part title="Made with">
              <ul className="space-y-2.5">
                {image.resources.map((r, i) => <Resource key={i} r={r} info={r.version_id != null ? versions?.[r.version_id] : undefined} known={!!versions} />)}
              </ul>
            </Part>
          )}
          {(["prompt", "negative"] as const).map((k) => {
            const text = image[k];
            return text && (
              <Part key={k} title={k === "prompt" ? "Prompt" : "Negative"}
                action={<Tooltip content="Copy" bubble><Button size="iconSm" variant="ghost" aria-label={`Copy ${k === "prompt" ? "prompt" : "negative prompt"}`} onClick={() => void copy(text, "Copied")}><Copy size={14} /></Button></Tooltip>}>
                <PromptBlock text={text} hidden={image.hidden_spans[k]} revealKey={`civitai:${image.id}`} />
              </Part>
            );
          })}
          {rows.some(([, v]) => v != null) && (
            <Part title="Settings">
              <dl className="space-y-2">
                {rows.map(([k, v]) => v != null && <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k}</dt><dd className="min-w-0 truncate tabular-nums text-neutral-100">{v}</dd></div>)}
              </dl>
            </Part>
          )}
        </aside>
      </div>
    </Dialog>
  );
}

const Part = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section aria-label={title} className="p-4 text-sm">
    <div className="mb-2 flex min-h-7 items-center justify-between"><h3 className="font-semibold text-neutral-200">{title}</h3>{action}</div>
    {children}
  </section>
);

const KINDS = { checkpoint: "Checkpoint", lora: "LoRA", embedding: "Embedding" };

function Resource({ r, info, known }: { r: CivitaiResource; info?: VersionInfo; known: boolean }) {
  const kind = info?.kind ?? r.kind;
  // One it only names by an id CivitAI no longer has.
  const name = info?.name ?? r.name ?? (r.version_id == null || known ? "No longer on CivitAI" : "…");
  const line = [kind && KINDS[kind], info?.version, r.weight != null && r.weight].filter(Boolean).join(" · ");
  const body = (
    <>
      <span className="grid h-12 w-9 shrink-0 place-items-center overflow-hidden rounded bg-raised">{info?.thumb ? <img src={info.thumb} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : <Boxes size={16} aria-hidden className="text-faint" />}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-neutral-100">{name}</span>
        <span className="block truncate text-xs text-muted">{line}</span>
      </span>
      {info && <span className="shrink-0 text-xs tabular-nums text-muted">{info.file ? <span className="inline-flex items-center gap-1"><Check size={13} aria-hidden />Installed</span> : info.size && <DownloadSize bytes={info.size} />}</span>}
    </>
  );
  const row = "flex items-center gap-3";
  return <li>{info && r.version_id != null ? <Link to={civitaiHref(info.model_id, r.version_id)} className={`${row} group hover:brightness-125`}>{body}</Link> : <span className={row}>{body}</span>}</li>;
}

const Step = ({ label, className, onClick, children }: { label: string; className: string; onClick: () => void; children: ReactNode }) => (
  <button type="button" aria-label={label} onClick={onClick} className={`absolute top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white backdrop-blur hover:bg-black/70 [@media(hover:none)]:hidden ${className}`}>{children}</button>
);
