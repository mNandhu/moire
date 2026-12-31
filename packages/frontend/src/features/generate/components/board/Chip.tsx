import { useContext, type ComponentProps } from "react";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import { TagLocks } from "../LayerFrame";
import { tagKey } from "../../lib/conversationLocks";
import { Lock, Undo2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { Cover, Placed } from "@/features/generate/lib/promptBoard";
import { formatWeight } from "@/features/tags/lib/tags";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { Tooltip } from "@/components/ui";
import { displayWord } from "../../lib/compose";
import { EmbeddingIcon, EmbeddingPreview } from "../ModelParts";
import { TagPreview } from "./TagPreview";
import { TONE } from "./tone";

/** The file a `<lora:name:0.7>` names. */
const loraFile = (written: string) => written.replace(/^<lora:|>$/g, "").split(":")[0];

export function Chip(props: Omit<ComponentProps<typeof TermChip>, "label">) {
  const { term } = props;
  if (term.kind === "lora") return <LoraChip {...props} />;
  return <TermChip {...props} label={term.kind === "embedding" ? displayWord(term.name) : term.written} />;
}

/** Apart, so only a LoRA's chip reads the model names. */
function LoraChip(props: Omit<ComponentProps<typeof TermChip>, "label">) {
  const nameOf = useModelName();
  return <TermChip {...props} label={nameOf("lora", loraFile(props.term.name))} />;
}

function TermChip({
  term,
  label,
  counts,
  repeated,
  onRemove,
  swap,
}: {
  term: Placed;
  /** What the chip says. */
  label: string;
  counts: Map<string, number>;
  repeated?: boolean;
  onRemove?: () => void;
  swap?: { label: string; run: () => void };
}) {
  const applied = useContext(AppliedEditContext);
  const embedding = term.kind === "embedding";
  const locks = useContext(TagLocks);
  const key = "tag:" + tagKey(term.name);
  const locked = locks?.locked.has(key);
  const alias = !!term.place?.alias_of;
  if (locks?.selecting && !term.dropped) {
    return (
      <button type="button" aria-pressed={locked} aria-label={`${locked ? "Unlock" : "Lock"} ${label}`}
        className={cn("inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-xs hover:brightness-125",
          locked ? "border-brand-400 bg-brand-500/20 text-brand-100" : TONE[term.box])}
        onClick={() => locks.toggle(key)}>
        {locked && <Lock size={11} className="shrink-0" />}<span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        {term.weight != null && <span>{formatWeight(term.weight)}</span>}
      </button>
    );
  }
  return (
    // Prose has nothing to add to what the chip says; a LoRA, its file.
    <Tooltip content={embedding ? <EmbeddingPreview name={label} />
      : term.kind === "tag" ? <TagPreview term={term} count={counts.get(term.place?.alias_of ?? term.name)} swap={swap} />
      : term.kind === "lora" && loraFile(term.name) !== label ? <span className="[overflow-wrap:anywhere]">{loraFile(term.name)}</span> : undefined}>
      <span
        tabIndex={0}
        className={cn(
          "inline-flex max-w-full cursor-default items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs outline-none",
          term.dropped ? "border-line/60 text-faint line-through" : TONE[term.box],
          applied?.added.includes(term.name) && "edit-added",
          alias && "border-dashed border-amber-400/70",
          repeated && "ring-1 ring-amber-400/70",
        )}
      >
        {locked && <Lock size={11} aria-label="Locked" className="shrink-0" />}
        {embedding && <EmbeddingIcon />}
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        {term.weight != null && <span className="text-[10px] opacity-70">{formatWeight(term.weight)}</span>}
        {onRemove && (
          <button
            type="button"
            aria-label={`${term.dropped ? "Bring back" : "Remove"} ${label}`}
            onClick={onRemove}
            className="-mr-0.5 shrink-0 rounded no-underline opacity-50 hover:bg-white/10 hover:opacity-100"
          >
            {term.dropped ? <Undo2 size={12} /> : <X size={12} />}
          </button>
        )}
      </span>
    </Tooltip>
  );
}

/** A layer's tags in a box, on their own line: a character's avatar and
 * name, else the layer's name. */
export function CoverRow({ cover, counts }: { cover: Cover; counts: Map<string, number> }) {
  const c = cover.layer.character;
  const shown = cover.terms.filter((t) => !t.self);
  const allOff = shown.length > 0 && shown.every((t) => t.dropped);
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5 transition-opacity", allOff && "opacity-50")}>
      <span className="inline-flex items-center gap-1.5 pr-0.5 text-xs text-muted">
        {c && <CharacterAvatar src={c.thumb_url} face={c.face} focus={c.focus} aspect={c.aspect} letter={cover.layer.label} className="h-5 w-5 ring-1 ring-line" />}
        {cover.layer.label}
      </span>
      {shown.map((t) => (
        <Chip key={t.name} term={t} counts={counts} onRemove={t.onToggle} />
      ))}
    </div>
  );
}
