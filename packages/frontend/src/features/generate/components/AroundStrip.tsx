import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui";
import { PartMark } from "./partMarks";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { embeddingsOf } from "../lib/embeddings";
import { useStyles, type Preset } from "../lib/generate";
import { displayWord } from "../lib/compose";
import { fullNegative, type GenerateForm } from "../lib/generateForm";
import { promptTerms } from "../lib/prompt/promptOutline";
import type { BoardLayer } from "../lib/promptBoard";
import { formatTag } from "@/features/tags/lib/tags";
import { cn } from "@/lib/cn";

/** The column before the prompt, folded: what each of its parts has set.
 * Any of them opens it. */
export function AroundStrip({ form, presets, layers, refused, noLoras, onOpen }: {
  form: GenerateForm;
  presets: readonly Preset[] | undefined;
  layers: readonly BoardLayer[];
  /** Parts ComfyUI refused something of. */
  refused: { loras: boolean; negative: boolean };
  /** The workflow has no place for LoRAs: none is sent. */
  noLoras: boolean;
  onOpen: () => void;
}) {
  const nameOf = useModelName();
  const style = useStyles().data?.find((s) => s._id === form.style);
  const nameOfPreset = (ref: GenerateForm["prefix"]) => ref && (presets?.find((p) => p._id === ref.id)?.name ?? ref.text);
  const loras = noLoras ? [] : form.loras.filter((l) => !l.off);
  const embeddings = embeddingsOf(form, presets);
  const avoided = promptTerms(fullNegative(form)).length;
  const item = (label: string, icon: ReactNode, /** True: the label says it. */ says: string | true | null | undefined, { count, bad, off }: { count?: number; bad?: boolean; off?: string } = {}) => (
    <Tooltip key={label} content={<span className="line-clamp-4 max-w-[18rem]">{says === true ? label : `${label}: ${off ?? (says || "none")}`}</span>}>
      <button type="button" onClick={onOpen} aria-label={says === true ? label : `${label}: ${off ?? count ?? (says ? "set" : "none")}`}
        className={cn("relative grid h-9 w-9 place-items-center rounded-lg hover:bg-line hover:text-neutral-100", bad ? "text-red-300" : says ? "text-neutral-300" : "text-faint/60")}>
        {icon}
        {!!count && <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-raised px-1 text-center text-2xs font-medium leading-4 tabular-nums text-neutral-200">{count}</span>}
      </button>
    </Tooltip>
  );
  return (
    <>
      {item("Style", <PartMark part="style" size={16} plain={!style} />, style?.name)}
      {item("Prefix", <PartMark part="prefix" size={16} plain={!form.prefix} />, nameOfPreset(form.prefix))}
      {form.characters.length ? form.characters.map((tag) => {
        const c = layers.find((l) => l.character?.tag === tag)?.character;
        return item(formatTag(tag), c
          ? <CharacterAvatar src={c.thumb_url} face={c.face} focus={c.focus} aspect={c.aspect} letter={formatTag(tag)[0]} className="h-7 w-7" />
          : <PartMark part="character" size={16} />, true);
      }) : item("Character", <PartMark part="character" size={16} plain />, null)}
      {item("LoRAs", <PartMark part="loras" size={16} plain={!loras.length || refused.loras} />, loras.map((l) => nameOf("lora", l.name)).join(", "), { count: loras.length, bad: refused.loras, off: noLoras ? "off for this workflow" : undefined })}
      {item("Embeddings", <PartMark part="embeddings" size={16} plain={!embeddings.length} />, embeddings.map((e) => nameOf("embedding", e.name)).join(", "), { count: embeddings.length })}
      {item("Negative", <PartMark part="negative" size={16} plain={!avoided || refused.negative} />, nameOfPreset(form.negativePreset) || promptTerms(form.negative).map((t) => displayWord(t.name)).join(", "), { count: avoided, bad: refused.negative })}
    </>
  );
}
