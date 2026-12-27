import { formatBytes } from "@/lib/format";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import type { Batch } from "@/features/generate/lib/generate";
import { downloadText, underWay, type BatchDownload } from "@/features/generate/lib/downloads";

const STRIPES = "repeating-linear-gradient(-45deg, rgb(167 139 250 / 0.7) 0 6px, transparent 6px 12px)";

/** How far a download is; striped while ComfyUI doesn't say. */
export function DownloadBar({ d, name }: { d: BatchDownload; name: string }) {
  const going = d.state === "running";
  const pct = d.state === "done" ? 100 : going && d.total ? Math.min(100, ((d.done ?? 0) / d.total) * 100) : null;
  return (
    <span role="progressbar" aria-label={`Downloading ${name}`} aria-valuenow={pct == null ? undefined : Math.round(pct)} aria-valuemin={0} aria-valuemax={100}
      className="mt-1 block h-1 overflow-hidden rounded-full bg-white/10">
      {pct != null
        ? <span className="block h-full rounded-full bg-brand-400 transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%` }} />
        : going && <span className="block h-full animate-stripes" style={{ backgroundImage: STRIPES, backgroundSize: "24px 100%" }} />}
    </span>
  );
}

/** The models a batch waits for, each with how far its download is; with
 * `tiles`, over a row of the images to come. */
export function BatchDownloads({ batch, tiles, className }: { batch: Batch; tiles?: boolean; className?: string }) {
  const nameOf = useModelName();
  const left = batch.downloads?.filter(underWay) ?? [];
  if (!left.length) return null;
  const { width, height, count } = batch.inputs;
  return (
    <div className={className}>
    <ul className="space-y-2">
      {left.map((d) => (
        <li key={d._id} className="text-xs">
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-neutral-100">{nameOf(d.kind, d.name)}</span>
            <span className="shrink-0 tabular-nums text-muted">{d.state === "running" ? downloadText(d) : d.size ? formatBytes(d.size) : "Waiting"}</span>
          </span>
          <DownloadBar d={d} name={nameOf(d.kind, d.name)} />
        </li>
      ))}
    </ul>
    {tiles && (
      <div className="mt-3 grid grid-cols-4 gap-2">
        {Array.from({ length: Math.min(count, 4) }, (_, i) => (
          <div key={i} className="grid place-items-center rounded-lg border border-dashed border-line text-xs text-faint" style={{ aspectRatio: width && height ? width / height : 2 / 3 }}>Waiting</div>
        ))}
      </div>
    )}
    </div>
  );
}
