import { useContext, type ComponentProps } from "react";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import { TagLocks } from "../LayerFrame";
import { tagKey } from "../../lib/conversationLocks";
import { Lock, Undo2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { repeatText, type Cover, type Placed } from "@/features/generate/lib/promptBoard";
import { formatWeight } from "@/features/tags/lib/tags";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { Tooltip } from "@/components/ui";
import { displayWord } from "../../lib/compose";
import { EmbeddingIcon, EmbeddingPreview } from "../ModelParts";
import { NOT_FOUND, TAG_HIT } from "@/features/tags/components/TagFind";
import { findsTag } from "@/features/tags/lib/tagFind";
import { TagFinding } from "./finding";
import { RepeatNote, TagPreview } from "./TagPreview";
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
  onEdit,
  swap,
  brought,
}: {
  term: Placed;
  /** What the chip says. */
  label: string;
  counts: Map<string, number>;
  /** Why it is marked as a repeat (`also in LoRAs`). */
  repeated?: string;
  onRemove?: () => void;
  /** Retype it where it stands. */
  onEdit?: () => void;
  swap?: { label: string; run: () => void };
  /** A layer's tag, not the Prompt's own: no outline. */
  brought?: boolean;
}) {
  const applied = useContext(AppliedEditContext);
  const embedding = term.kind === "embedding";
  const locks = useContext(TagLocks);
  const key = "tag:" + tagKey(term.name);
  const locked = locks?.locked.has(key);
  const alias = !!term.place?.alias_of;
  const file = term.kind === "lora" && loraFile(term.name) !== label && loraFile(term.name);
  const finding = useContext(TagFinding);
  const found = !!finding && findsTag(finding, label, term.name, term.place?.alias_of);
  const fade = finding && !found ? NOT_FOUND : undefined;
  const hit = { [TAG_HIT]: found ? "" : undefined };
  const why = repeated && <RepeatNote text={repeated} />;
  if (locks?.selecting && !term.dropped) {
    return (
      <button type="button" {...hit} aria-pressed={locked} aria-label={`${locked ? "Unlock" : "Lock"} ${label}`}
        className={cn(fade, "scroll-mb-96 scroll-mt-24 inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-left text-xs hover:brightness-125",
          locked ? "border-brand-400 bg-brand-500/20 text-brand-100" : cn(TONE[term.box], brought && "border-transparent"))}
        onClick={() => locks.toggle(key)}>
        {locked && <Lock size={11} className="shrink-0" />}<span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        {term.weight != null && <span>{formatWeight(term.weight)}</span>}
      </button>
    );
  }
  return (
    // Prose has nothing to add to what the chip says; a LoRA, its file.
    <Tooltip content={embedding ? <><EmbeddingPreview name={label} />{why}</>
      : term.kind === "tag" ? <TagPreview term={term} count={counts.get(term.place?.alias_of ?? term.name)} swap={swap} repeated={repeated} />
      : file || why ? <>{file && <span className="[overflow-wrap:anywhere]">{file}</span>}{why}</> : undefined}>
      <span
        // Its name is the tab stop when it can be edited.
        tabIndex={onEdit ? undefined : 0}
        {...hit}
        className={cn(
          // Clear of the page's header and the run bar pinned under the sheet.
          "scroll-mb-96 scroll-mt-24",
          fade,
          "inline-flex max-w-full cursor-default items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs outline-none",
          term.dropped ? "border-line/60 text-faint line-through" : TONE[term.box],
          brought && "border-transparent",
          applied?.added.includes(term.name) && "edit-added",
          alias && "border-dashed border-amber-400/70",
          repeated && "ring-1 ring-amber-400/70",
        )}
      >
        {locked && <Lock size={11} aria-label="Locked" className="shrink-0" />}
        {embedding && <EmbeddingIcon />}
        {onEdit ? (
          <button type="button" data-tag-act aria-label={`Edit ${label}`} onClick={onEdit} className="min-w-0 cursor-text rounded text-left [overflow-wrap:anywhere]">{label}</button>
        ) : (
          <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        )}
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

/** A layer's tags in a box, set in from the Prompt's own: a character's
 * avatar and name, else the layer's name, and its tags wrapping beside it. */
export function CoverRow({ cover, counts, repeats }: { cover: Cover; counts: Map<string, number>; repeats: ReadonlyMap<string, readonly string[]> }) {
  const c = cover.layer.character;
  const shown = cover.terms.filter((t) => !t.self);
  const allOff = shown.length > 0 && shown.every((t) => t.dropped);
  return (
    <div
      role="group"
      aria-label={`From ${cover.layer.label}`}
      className={cn("-mx-1.5 flex items-start gap-1.5 rounded-md bg-white/[0.04] p-1.5 transition-opacity", allOff && "opacity-50")}
    >
      {c && <CharacterAvatar src={c.thumb_url} face={c.face} focus={c.focus} aspect={c.aspect} letter={cover.layer.label} className="mt-px h-5 w-5 shrink-0 ring-1 ring-line" />}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <span className="pr-0.5 text-xs text-muted">{cover.layer.label}</span>
        {shown.map((t) => (
          <Chip key={t.name} term={t} counts={counts} repeated={repeatText(repeats, t, cover.layer.label)} onRemove={t.onToggle} brought />
        ))}
      </div>
    </div>
  );
}
