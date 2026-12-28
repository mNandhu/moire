import { Link, useLocation } from "react-router-dom";
import { Check } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { Cover } from "@/features/generate/components/models/ModelTile";
import { civitaiHref, type FromList, type CivitaiTile as Tile } from "../lib/civitai";
import { useLinking } from "../hooks/useLinking";
import { Creator, Metrics } from "./parts";

/** One of CivitAI's models, leading to its page: its picture, who made it,
 * its name and figures, and its size or the version installed. */
export function CivitaiTile({ model }: { model: Tile }) {
  const { pathname, search } = useLocation();
  const linking = useLinking();
  return (
    <Link to={civitaiHref(model.id, undefined, linking)} state={{ list: pathname + search } satisfies FromList} className="group relative block aspect-[2/3] overflow-hidden bg-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
      {model.cover
        ? <img src={model.cover.thumb} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" className="h-full w-full object-cover object-[50%_20%] transition-[filter] group-hover:brightness-110" />
        : <Cover />}
      <span className="absolute inset-x-0 bottom-0 flex flex-col bg-gradient-to-t from-black/90 via-black/65 to-transparent px-2.5 pb-2.5 pt-20">
        {model.creator && <span className="mb-1 min-w-0 text-xs text-neutral-200"><Creator creator={model.creator} /></span>}
        <span className="line-clamp-2 text-sm font-medium leading-snug text-neutral-50 [overflow-wrap:anywhere]">{model.name}</span>
        <span className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-neutral-300">
          <Metrics stats={model.stats} />
          {model.have
            ? <span className="inline-flex min-w-0 items-center gap-1 text-neutral-50"><Check size={13} aria-hidden className="shrink-0" /><span className="sr-only">Installed:</span><span className="truncate">{model.have}</span></span>
            : model.size && <span className="tabular-nums">{formatBytes(model.size)}</span>}
        </span>
      </span>
    </Link>
  );
}
