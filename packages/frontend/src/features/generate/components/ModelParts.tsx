import { Children, useState, type ReactNode } from "react";
import { ArrowUpDown, ExternalLink, Plus, Puzzle, X } from "lucide-react";
import { Link } from "react-router-dom";
import { Tooltip } from "@/components/ui";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { Picker } from "@/components/ui/Picker";
import { BreakableName } from "./BreakableName";
import { PartMark, type PartKey } from "./partMarks";
import { smallThumb } from "@/lib/media";
import { plural } from "@/lib/format";
import { cn } from "@/lib/cn";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { useComfyModels, useModelCovers, type Preset } from "../lib/generate";
import type { GenerateForm } from "../lib/generateForm";
import { embeddingsOf, moveEmbedding, weighEmbedding, withEmbedding, withoutEmbedding, type EmbeddingUse } from "../lib/embeddings";
import { modelHref } from "../lib/modelPage";
import { LayerFrame } from "./LayerFrame";

const same = (a: string) => stemOf(a).toLowerCase();

/** Whether ComfyUI has an embedding; undefined while its list is on the way. */
function useInstalled(name: string): boolean | undefined {
  const { data } = useComfyModels();
  return data?.embeddings.some((e) => same(e) === same(name));
}

/** What there is to say of an embedding on hover: an image made with it, how
 * many there are, whether ComfyUI has it, and its page. */
export function EmbeddingPreview({ name }: { name: string }) {
  const nameOf = useModelName();
  const { data: covers } = useModelCovers();
  const installed = useInstalled(name);
  const cover = Object.entries(covers?.embeddings ?? {}).find(([key]) => same(key) === same(name))?.[1];
  return (
    <div className="flex items-center gap-3">
      {cover?.thumb_url && <img src={smallThumb(cover.thumb_url)} alt="" className="h-16 w-12 shrink-0 rounded object-cover" />}
      <div className="min-w-0 space-y-0.5">
        <div className="font-medium text-neutral-50 [overflow-wrap:anywhere]">{nameOf("embedding", name)}</div>
        <div className="text-xs text-faint">Embedding{cover?.images ? ` · ${plural(cover.images, "image")}` : ""}</div>
        {installed === false && <div className="text-xs text-red-300">Not installed in ComfyUI</div>}
        <Link to={modelHref("embedding", name)} className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200">
          Its page <ExternalLink size={11} aria-hidden />
        </Link>
      </div>
    </div>
  );
}

// What most negative embeddings are called; a wrong guess is one click to move.
const NEGATIVE_NAME = /neg|bad|worst|unrealistic|ugly/i;

function EmbeddingRow({ use, onChange }: { use: EmbeddingUse; onChange: (edit: (f: GenerateForm) => GenerateForm) => void }) {
  const shown = useModelName()("embedding", use.name);
  const installed = useInstalled(use.name);
  const side = (
    <span className={use.side === "positive" ? "text-emerald-300" : "text-rose-300"}>{use.side === "positive" ? "Positive" : "Negative"}</span>
  );
  // Few are ever weighed, so its stepper shows once one is, and stays when
  // stepped back through 1.
  const [weighed, setWeighed] = useState(use.weight !== 1);
  if (!weighed && use.weight !== 1) setWeighed(true);
  return (
    <li className="flex items-center gap-2 py-1.5">
      <div className="min-w-0 flex-1">
        <Tooltip content={<EmbeddingPreview name={use.name} />} className="max-w-full">
          <span className={cn("font-mono text-xs [overflow-wrap:anywhere]", installed === false ? "text-red-300" : "text-neutral-100")}><BreakableName name={shown} /></span>
        </Tooltip>
        {use.at.in === "preset" ? (
          <div className="truncate text-xs text-faint">{side}{use.at.preset && `, in ${use.at.preset}`}</div>
        ) : (
          <button type="button" onClick={() => onChange((f) => moveEmbedding(f, use))}
            aria-label={`Move ${shown} to the ${use.side === "positive" ? "negative" : "positive"} prompt`}
            className={cn("mt-1 flex items-center gap-1 rounded-full px-2 py-0.5 text-xs [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:px-3",
              use.side === "positive" ? "bg-emerald-400/10 hover:bg-emerald-400/20" : "bg-rose-400/10 hover:bg-rose-400/20")}>
            {side}<ArrowUpDown size={11} aria-hidden className={use.side === "positive" ? "text-emerald-300/60" : "text-rose-300/60"} />
          </button>
        )}
      </div>
      {weighed && use.at.in === "text" && (
        <NumberStepper label={`${shown} weight`} value={use.weight} onChange={(n) => onChange((f) => weighEmbedding(f, use, n))}
          step={0.05} min={0} max={2} small hideLabel />
      )}
      {use.at.in !== "preset" && (
        <button type="button" onClick={() => onChange((f) => withoutEmbedding(f, use))} aria-label={`Remove ${shown}`}
          className="shrink-0 rounded p-1 text-muted hover:bg-line hover:text-neutral-100 [@media(pointer:coarse)]:p-3">
          <X size={14} />
        </button>
      )}
    </li>
  );
}

/** The embeddings the prompts name, however they got there: one typed in the
 * text shows here, and one added here is written in the text. */
export function EmbeddingsPart({ form, setForm, presets, installed, column }: {
  form: GenerateForm;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
  presets: readonly Preset[] | undefined;
  installed: readonly string[];
  /** In the column of its own, not a row of the sheet. */
  column?: boolean;
}) {
  const nameOf = useModelName();
  const uses = embeddingsOf(form, presets);
  return (
    <LayerFrame>
    <section aria-label="Embeddings">
      <PartHead label="Embeddings" part="embeddings" column={column} count={uses.length}>
        <Picker
          aria-label="Add embedding"
          value=""
          options={installed.map((n) => ({ value: n, label: nameOf("embedding", n), keywords: n }))}
          onChange={(n) => setForm((f) => withEmbedding(f, n, NEGATIVE_NAME.test(n) ? "negative" : "positive"))}
          searchable
          align={column ? "left" : "right"}
          portal
          trigger={() => <AddLabel>Embedding</AddLabel>}
        />
      </PartHead>
      {uses.length > 0 && (
        <ul className="divide-y divide-line/60">
          {uses.map((use, i) => <EmbeddingRow key={`${use.side}:${use.name}:${i}`} use={use} onChange={setForm} />)}
        </ul>
      )}
    </section>
    </LayerFrame>
  );
}

/** A models part's heading: its name, how many, and its Add button. */
export function PartHead({ label, part, column, count, picked, children }: { label: string; part: PartKey; column?: boolean; count?: number; /** After the name, in place of how many. */ picked?: ReactNode; children: ReactNode }) {
  return (
    <div className={cn("flex min-h-[2.25rem] items-center", picked ? "gap-2" : "gap-3")}>
      {column ? (
        <span className="flex shrink-0 items-center gap-2 text-[13px] font-semibold text-neutral-100"><PartMark part={part} />{label}</span>
      ) : (
        <span className="w-[4.5rem] shrink-0 text-xs font-medium text-muted">{label}</span>
      )}
      {picked ?? <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-faint">{count ? count : null}</span>}
      {Children.toArray(children)}
    </div>
  );
}

export function AddLabel({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-muted hover:bg-line hover:text-neutral-100">
      <Plus size={14} /> {children}
    </span>
  );
}

/** An embedding's mark, in a chip. */
export const EmbeddingIcon = () => <Puzzle size={11} aria-hidden className="shrink-0" />;
