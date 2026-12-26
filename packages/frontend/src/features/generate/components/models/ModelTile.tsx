import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { MoireMark } from "@/components/ui/Logo";
import { cn } from "@/lib/cn";

/** The grid the Models page's tiles sit in. */
export const TILES = "grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2 sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]";

/** The best image of a model, or the quiet mark where there is none to show. */
export function Cover({ src, className }: { src?: string | null; className?: string }) {
  return src ? (
    <img src={src} alt="" loading="lazy" decoding="async" className={cn("h-full w-full object-cover object-[50%_20%]", className)} />
  ) : (
    <span className={cn("grid h-full w-full place-items-center bg-surface pb-10 opacity-30", className)}>
      <MoireMark size={44} />
    </span>
  );
}

/** A file name that wraps after its underscores before anywhere else. */
export const Breakable = ({ name }: { name: string }) =>
  name.split(/(?<=_)/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>);

/** A tile's picture: a landscape one, all a model may have, is a
 * square that fades into its own blurred light, as an upright crop would lose most of it. */
function TileCover({ src }: { src: string }) {
  const [wide, setWide] = useState<boolean>();
  const measure = (el: HTMLImageElement | null) => { if (el?.complete && el.naturalWidth) setWide(el.naturalWidth > el.naturalHeight); };
  return (
    <span className="block h-full w-full transition-[filter] group-hover:brightness-110">
      {wide && <img src={src} alt="" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-70 blur-2xl" />}
      <img ref={measure} onLoad={(e) => measure(e.currentTarget)} src={src} alt="" loading="lazy" decoding="async"
        className={cn("relative w-full object-cover", wide ? "aspect-square [mask-image:linear-gradient(black_75%,transparent)]" : "h-full object-[50%_20%]", wide === undefined && "opacity-0")} />
    </span>
  );
}

/** One model or workflow, leading to its page: its picture, its name and a
 * line under it. `action`: a control over the line's start, which holds its
 * place there. */
export function ModelTile({ name, line, src, to, action }: { name: string; line: ReactNode; src?: string | null; to: string; action?: ReactNode }) {
  return (
    <div className="relative">
    <Link to={to} className="group relative block aspect-[2/3] overflow-hidden bg-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-400">
      {src ? <TileCover key={src} src={src} /> : <Cover />}
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-2.5 pb-2.5 pt-12">
        <span className="line-clamp-2 text-sm font-medium leading-snug text-neutral-50 [overflow-wrap:anywhere]"><Breakable name={name} /></span>
        <span className="mt-0.5 block truncate text-xs tabular-nums text-neutral-300">{line}</span>
      </span>
    </Link>
    {action && <div className="absolute bottom-2.5 left-2.5">{action}</div>}
    </div>
  );
}
