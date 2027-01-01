import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Boxes, Image as ImageIcon, Type, Workflow } from "lucide-react";
import { ButtonLink, EmptyState } from "@/components/ui";
import { fuzzyRank } from "@/lib/fuzzy";
import { plural } from "@/lib/format";
import { smallThumb } from "@/lib/media";
import { DropWorkflows } from "@/features/metadata/components/ImportWorkflows";
import { NO_FAMILY, familyFromImage, familyLabel, familyPictures, familyRange, type WorkflowFamily } from "@/features/metadata/lib/workflows";
import type { Generator, ModelCover } from "../../lib/generate";
import { testState } from "../../lib/generatorRunBar";
import { modelHref } from "../../lib/modelPage";
import { generatorFor } from "../InGenerate";

const PICTURES = 3;

type RowItem = {
  id: string;
  name: ReactNode;
  /** Its name as the search reads it. */
  words: string;
  line: string;
  pictures: string[];
  images: number;
  state: ReactNode;
  /** It draws over an image, not from noise; null, nothing says. */
  fromImage: boolean | null;
};

/** Generate's workflows, then those found in the images: a row each, as most
 * have no name and are told apart by what they do and when. In both, those
 * that draw over an image stand apart. */
export function WorkflowList({ generators, families, covers, query }: { generators: Generator[]; families: WorkflowFamily[]; covers: Record<string, ModelCover> | undefined; query: string }) {
  const mine = generators.map((g): RowItem => {
    const state = testState(g), cover = covers?.[g._id];
    const line = g.bases.join(", ") || "Any base model";
    return {
      id: g._id, fromImage: g.starts === "needs", name: g.name, words: g.name, line, pictures: cover?.thumb_url ? [cover.thumb_url] : [], images: cover?.images ?? 0,
      state: state === "failed" ? <Amber>Test failed</Amber> : state === "untested" ? <Amber>Needs a test run</Amber> : null,
    };
  });
  const found = families.map((f): RowItem => {
    const does = familyLabel(f);
    const sum = (of: (v: WorkflowFamily["versions"][number]) => number) => f.versions.reduce((n, v) => n + of(v), 0);
    const unmapped = sum((v) => v.row.needs_mapping), guessed = sum((v) => v.row.guessed ?? 0);
    // Named by nobody and no file of it known: what it does says more.
    const unnamed = f.id !== null && f.unnamed && !f.versions.some((v) => v.row.file_name);
    const when = familyRange(f);
    const line = [f.id !== null && !unnamed && does, when, plural(f.versions.length, "version")].filter(Boolean).join(" · ");
    return {
      id: f.id ?? NO_FAMILY,
      fromImage: f.id === null ? null : familyFromImage(f),
      name: unnamed ? <><span className="font-normal text-muted">Unnamed · </span>{does}</> : f.id === null ? "Images without a workflow" : f.name,
      words: `${unnamed ? `unnamed ${does}` : f.id === null ? "images without a workflow" : f.name}`,
      line, pictures: familyPictures(f, PICTURES), images: f.images,
      state: unmapped ? <Amber>{unmapped.toLocaleString()} unmapped</Amber> : guessed ? <Amber>{guessed.toLocaleString()} guessed</Amber>
        : f.id && generatorFor(generators, { family: f.id }) ? <span className="text-faint">In Generate</span> : null,
    };
  });
  const q = query.trim();
  const match = (items: RowItem[]) => (q ? fuzzyRank(q, items, (i) => `${i.words} ${i.line}`, items.length) : items);
  const groups = [{ title: "In Generate", items: match(mine) }, { title: "From your images", items: match(found) }].filter((g) => g.items.length);
  return (
    <DropWorkflows>
      {groups.length ? (
        <div className="space-y-10">
          {groups.map((g) => (
            <section key={g.title} aria-label={g.title}>
              <h2 className="mb-3 text-base font-semibold text-neutral-50">{g.title}</h2>
              <ByStart items={g.items} />
            </section>
          ))}
        </div>
      ) : q ? <p className="py-10 text-center text-sm text-faint">No match</p>
        : <EmptyState icon={Boxes} title="No workflows yet" actions={<ButtonLink to="/settings?section=comfyui">ComfyUI settings</ButtonLink>} />}
    </DropWorkflows>
  );
}

const Rows = ({ items }: { items: RowItem[] }) => <ul className="divide-y divide-line">{items.map((i) => <li key={i.id}><WorkflowRow item={i} /></li>)}</ul>;

const STARTS = [{ title: "Text to image", icon: Type, fromImage: false }, { title: "Image to image", icon: ImageIcon, fromImage: true }];

function ByStart({ items }: { items: RowItem[] }) {
  const rest = items.filter((i) => i.fromImage === null);
  return (
    <div className="space-y-6">
      {STARTS.map(({ title, icon: Icon, fromImage }) => {
        const own = items.filter((i) => i.fromImage === fromImage);
        return own.length > 0 && (
          <div key={title} role="group" aria-label={title}>
            <h3 className="flex items-center gap-2 border-b border-line-strong pb-2 text-sm font-medium text-neutral-100">
              <Icon size={16} className={fromImage ? "text-brand-400" : "text-muted"} />{title}
              <span className="text-xs tabular-nums text-faint">{own.length}</span>
            </h3>
            <Rows items={own} />
          </div>
        );
      })}
      {rest.length > 0 && <Rows items={rest} />}
    </div>
  );
}

const Amber = ({ children }: { children: ReactNode }) => <span className="text-amber-300">{children}</span>;

function WorkflowRow({ item }: { item: RowItem }) {
  return (
    <Link to={modelHref("workflow", item.id)} className="group -mx-2 flex items-center gap-4 rounded-lg px-2 py-2.5 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-brand-400">
      {/* As wide with fewer pictures, so the names line up. */}
      <span className="flex w-12 shrink-0 gap-1 sm:w-[9.5rem]">
        {item.pictures.length ? item.pictures.map((src, i) => (
          <img key={src} src={smallThumb(src)} alt="" loading="lazy" decoding="async" className={`h-16 w-12 rounded object-cover object-[50%_20%] ${i ? "max-sm:hidden" : ""}`} />
        )) : <span className="grid h-16 w-12 place-items-center rounded bg-surface text-faint"><Workflow size={16} /></span>}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium text-neutral-100 [overflow-wrap:anywhere]">{item.name}</span>
        <span className="mt-0.5 block text-xs text-muted">{item.line}</span>
      </span>
      <span className="shrink-0 text-right text-xs tabular-nums">
        <span className="block text-neutral-300">{item.images ? plural(item.images, "image") : "No images yet"}</span>
        {item.state && <span className="mt-0.5 block">{item.state}</span>}
      </span>
    </Link>
  );
}
