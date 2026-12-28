import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Download, ExternalLink, Heart, MessageSquare, ThumbsUp, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatBytes } from "@/lib/format";
import { makerHref, short, type CivitaiCreator, type CivitaiKind, type CivitaiModel, type CivitaiStats, type CivitaiVersion, type RichNode } from "../lib/civitai";

/** One figure under its icon's meaning, said in full to a screen reader. */
export function Figure({ Icon, n, name, size = 12 }: { Icon: LucideIcon; n: number; name: string; size?: number }) {
  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <Icon size={size} aria-hidden className="shrink-0" />
      <span aria-hidden>{short(n)}</span>
      <span className="sr-only">{n.toLocaleString()} {name}</span>
    </span>
  );
}

export function Metrics({ stats, large }: { stats: CivitaiStats; large?: boolean }) {
  const size = large ? 16 : 12;
  return (
    <span className={cn("inline-flex items-center", large ? "gap-4 text-sm text-muted" : "gap-2.5")}>
      <Figure Icon={Download} n={stats.downloads} name="downloads" size={size} />
      <Figure Icon={ThumbsUp} n={stats.likes} name="likes" size={size} />
      <Figure Icon={MessageSquare} n={stats.comments} name="comments" size={size} />
    </span>
  );
}

/** What a model that isn't installed will take to download. */
export const DownloadSize = ({ bytes, className }: { bytes: number; className?: string }) => (
  <span className={cn("inline-flex shrink-0 items-center gap-1 tabular-nums", className)}>
    <Download size={13} aria-hidden />
    <span className="sr-only">Not installed, </span>{formatBytes(bytes)}
  </span>
);

export const Reactions = ({ likes, hearts }: { likes: number; hearts: number }) => (
  <span className="inline-flex items-center gap-2.5 text-xs">
    <Figure Icon={ThumbsUp} n={likes} name="likes" size={12} />
    <Figure Icon={Heart} n={hearts} name="hearts" size={12} />
  </span>
);

/** The model where it comes from. */
export const OpenOnCivitai = ({ model, version }: { model: CivitaiModel; version?: CivitaiVersion }) => (
  <a href={version ? `${model.url}?modelVersionId=${version.id}` : model.url} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 text-sm text-muted hover:text-neutral-100"><ExternalLink size={14} /> <span className="max-md:sr-only">Open on CivitAI</span></a>
);

/** Its maker, leading to the rest they made. */
export const Maker = ({ kind, creator }: { kind: CivitaiKind | null; creator: CivitaiCreator }) => (
  <Link to={makerHref(kind ?? "checkpoint", creator.name)} className="inline-flex min-w-0 text-neutral-200 hover:text-white"><Creator creator={creator} size={24} /></Link>
);

/** Who made it: their picture, or their initial, and name. */
export function Creator({ creator, size = 20 }: { creator: CivitaiCreator; size?: number }) {
  const [failed, setFailed] = useState(false);
  const box = { width: size, height: size };
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {creator.image && !failed
        ? <img src={creator.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} style={box} className="shrink-0 rounded-full object-cover" />
        : <span aria-hidden style={{ ...box, fontSize: size / 2 }} className="grid shrink-0 place-items-center rounded-full bg-brand-900 text-brand-100">{creator.name[0]?.toUpperCase()}</span>}
      <span className="truncate">{creator.name}</span>
    </span>
  );
}

const TAGS: Record<string, { as: keyof JSX.IntrinsicElements; className?: string }> = {
  p: { as: "p", className: "mb-2.5" },
  h: { as: "h3", className: "mb-1.5 mt-4 font-semibold text-neutral-50 first:mt-0" },
  ul: { as: "ul", className: "mb-2.5 list-disc pl-5" },
  ol: { as: "ol", className: "mb-2.5 list-decimal pl-5" },
  li: { as: "li", className: "[&>p]:mb-0" },
  pre: { as: "pre", className: "mb-2.5 overflow-x-auto rounded-lg bg-sunken p-3 text-xs" },
  code: { as: "code", className: "font-mono text-[0.9em]" },
  strong: { as: "strong", className: "font-semibold" },
  em: { as: "em" },
};

/** A long bare address reads as its site and its end. */
const linkText = (href: string, children: RichNode[]): ReactNode => {
  const text = children.every((c) => typeof c === "string") ? children.join("") : null;
  const m = text && /^https?:\/\/([^/]+)(\/.*)?$/.exec(text.trim());
  if (!m) return <Rich nodes={children} />;
  const path = m[2] ?? "";
  return m[1] + (path.length > 32 ? `/…${path.slice(-24)}` : path === "/" ? "" : path) || href;
};

/** A description, built from the server's nodes: nobody's HTML is put on the
 * page. */
export function Rich({ nodes }: { nodes: RichNode[] }) {
  return nodes.map((n, i) => {
    if (typeof n === "string") return <Fragment key={i}>{n}</Fragment>;
    if (n.tag === "br") return <br key={i} />;
    if (n.tag === "a" && n.href) return <a key={i} href={n.href} target="_blank" rel="noopener noreferrer" className="text-brand-300 [overflow-wrap:anywhere] hover:text-brand-200 hover:underline">{linkText(n.href, n.children)}</a>;
    const { as: As, className } = TAGS[n.tag] ?? { as: "span" as const };
    return <As key={i} className={className}><Rich nodes={n.children} /></As>;
  });
}
