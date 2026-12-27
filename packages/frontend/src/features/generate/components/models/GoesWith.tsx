import { Link } from "react-router-dom";
import { MoireMark } from "@/components/ui/Logo";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import { baseOf, basesText, goingWith, loraBases } from "../../lib/baseModels";
import { useComfyModels, useModelCovers, useModelProfiles, type ModelCover } from "../../lib/generate";
import { modelHref } from "../../lib/modelPage";
import { Heading, ModelRow, ModelRows } from "./PageSections";

/** How many of each are listed; twice that where it is the only kind. */
const SHOWN = 6;

type Kind = "checkpoint" | "lora" | "embedding" | "workflow";
type Companion = { id: string; name: string; to: string; bases?: string; cover?: ModelCover };
export type Companions = { title: string; all: string; items: Companion[] }[];

/** What a model with no images of its own can be used with, those with the
 * most images first: LoRAs and checkpoints on `bases`, itself left out.
 * Where nothing says what goes with it, the others of its kind. */
export function useCompanions(kind: Kind | null, name: string, bases: readonly string[]): Companions {
  const { data: models } = useComfyModels();
  const { data: profiles } = useModelProfiles();
  const { data: covers } = useModelCovers();
  const nameOf = useModelName();
  if (!kind || !models || !profiles || !covers) return [];
  const known = bases.length > 0 && kind !== "embedding";
  const found = known ? goingWith(bases, models.checkpoints, models.loras, profiles)
    : { checkpoints: kind === "checkpoint" || kind === "workflow" ? models.checkpoints : [], loras: kind === "lora" ? models.loras : [] };
  const byUse = (a: Companion, b: Companion) => Number(!!b.cover?.thumb_url) - Number(!!a.cover?.thumb_url) || (b.cover?.images ?? 0) - (a.cover?.images ?? 0) || a.name.localeCompare(b.name);
  const checkpoints = found.checkpoints.filter((c) => kind !== "checkpoint" || ckptKey(c) !== ckptKey(name))
    .map((c): Companion => ({ id: c, name: nameOf("checkpoint", c), to: modelHref("checkpoint", c), bases: baseOf(c, profiles) ?? "", cover: covers.checkpoints[ckptKey(c)] })).sort(byUse);
  const loras = [...new Set(found.loras.map(stemOf))].filter((l) => kind !== "lora" || l !== name)
    .map((l): Companion => ({ id: l, name: nameOf("lora", l), to: modelHref("lora", l), bases: loraBases(l, profiles).join(", "), cover: covers.loras[l] })).sort(byUse);
  const embeddings = kind !== "embedding" ? [] : models.embeddings.map(stemOf).filter((n) => n !== name)
    .map((n): Companion => ({ id: n, name: nameOf("embedding", n), to: modelHref("embedding", n), cover: covers.embeddings[n] })).sort(byUse);
  const on = known ? ` on ${basesText(bases)}` : "";
  const rows = [
    { title: known ? `LoRAs for ${basesText(bases)}` : "Other LoRAs", all: "/models?tab=loras", items: loras },
    { title: `${kind === "checkpoint" ? "Other checkpoints" : "Checkpoints"}${on}`, all: "/models", items: checkpoints },
    { title: "Other embeddings", all: "/models?tab=embeddings", items: embeddings },
  ].filter((r) => r.items.length);
  // A LoRA needs a checkpoint before it needs another LoRA.
  if (kind !== "checkpoint") rows.reverse();
  return rows.map((r) => ({ ...r, items: r.items.slice(0, rows.length > 1 ? SHOWN : 2 * SHOWN) }));
}

export function GoesWith({ rows }: { rows: Companions }) {
  return rows.map((r) => (
    <section key={r.title} aria-label={r.title}>
      <Heading>{r.title}</Heading>
      <ModelRows>
        {r.items.map((i) => <ModelRow key={i.id} to={i.to} src={i.cover?.thumb_url} name={i.name} count={i.cover?.images ?? 0} detail={i.bases && <span>{i.bases}</span>} />)}
      </ModelRows>
      <Link to={r.all} className="mt-1 inline-block text-xs text-muted hover:text-neutral-100">See all</Link>
    </section>
  ));
}

/** Where a model's best images go, while it has none. */
export const NoImages = () => (
  <div className="flex h-36 w-full shrink-0 flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-line-strong text-sm text-muted sm:h-[26rem] sm:w-[17.33rem]">
    <span className="opacity-40"><MoireMark size={44} /></span>
    No images yet
  </div>
);
