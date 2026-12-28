import { useLayoutEffect, useRef } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Picker } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatBytes, plural } from "@/lib/format";
import { useModelCovers } from "@/features/generate/lib/generate";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import type { CivitaiKind, CivitaiVersion } from "../../lib/civitai";

/** From this many versions, they are also in a list that can be searched. */
const MANY = 7;

/** `images`: none while they aren't counted. */
const Installed = ({ images }: { images: number | null }) => (images == null ? "Installed" : <><span className="sr-only">Installed, </span>{plural(images, "image")}</>);

/** A model's versions: how many images of yours each has, or what it would
 * take to download. */
export function VersionTabs({ kind, versions, at, onPick }: { kind: CivitaiKind | null; versions: CivitaiVersion[]; at: CivitaiVersion; onPick: (id: number) => void }) {
  const current = useRef<HTMLButtonElement>(null);
  const { data: covers } = useModelCovers();
  const images = (file: string) => (!kind || !covers ? null : (covers[`${kind}s`][kind === "checkpoint" ? ckptKey(file) : stemOf(file)]?.images ?? 0));
  useLayoutEffect(() => {
    const el = current.current, row = el?.parentElement;
    if (el && row) row.scrollLeft = Math.max(0, el.offsetLeft - row.offsetLeft - row.clientWidth / 3);
  }, [at.id]);
  return (
    <div className="mb-5 mt-3 flex items-stretch gap-6 border-b border-line">
      <div role="tablist" aria-label="Versions" className="-mb-px flex min-w-0 flex-1 gap-6 overflow-x-auto [scrollbar-width:none]">
        {versions.map((v) => {
          const on = v.id === at.id;
          return (
            <button key={v.id} ref={on ? current : undefined} type="button" role="tab" aria-selected={on} onClick={() => onPick(v.id)}
              className={cn("flex h-14 shrink-0 flex-col items-start justify-center border-b-2 text-sm transition-colors", on ? "border-brand-500 font-medium text-neutral-50" : "border-transparent text-muted hover:text-neutral-100")}>
              <span className="max-w-56 truncate">{v.name}</span>
              {v.file ? <span className="flex items-center gap-1 text-xs font-normal tabular-nums text-neutral-300"><Check size={12} aria-hidden /><Installed images={images(v.file)} /></span>
                : !!v.size && <span className="text-xs font-normal tabular-nums text-faint">{formatBytes(v.size)}</span>}
            </button>
          );
        })}
      </div>
      {versions.length >= MANY && (
        <Picker value={String(at.id)} aria-label="All versions" align="right" searchable onChange={(v) => onPick(Number(v))}
          options={versions.map((v) => ({ value: String(v.id), label: v.name, detail: v.base ?? undefined, hint: v.file ? <Check size={13} aria-label="Installed" /> : undefined }))}
          trigger={() => <span className="flex h-14 items-center gap-1 text-sm text-muted hover:text-neutral-100">{versions.length} versions<ChevronDown size={14} /></span>} />
      )}
    </div>
  );
}
