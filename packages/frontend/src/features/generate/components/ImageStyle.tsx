import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Palette } from "lucide-react";
import { useToast } from "@/components/ui/Toasts";
import type { GenMeta } from "@/features/metadata/lib/gen";
import { useComfyStatus, useStyles, useStyleWords } from "../lib/generate";
import { draftOfStyle, styleOfImage, wordsOfImage } from "../lib/styles";
import { StyleDialog } from "./StyleDialog";

/** The saved style an image was made in, or a way to save its own. */
export function ImageStyle({ imageId, gen, hideNegative }: {
  imageId: string;
  gen: GenMeta;
  /** Its negative holds words the sensitivity filter hides. */
  hideNegative: boolean;
}) {
  const { data: status } = useComfyStatus();
  const { data: styles } = useStyles();
  const [open, setOpen] = useState(false);
  if (!status?.configured || !styles || !gen.model) return null;
  const style = styleOfImage(gen, styles);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={style && `Style: ${style.name}`}
        className="inline-flex min-w-0 items-center gap-1 text-xs text-brand-300 hover:text-brand-200 [@media(pointer:coarse)]:min-h-10">
        <Palette size={12} className={style ? "shrink-0 text-yellow-300" : "shrink-0"} /> <span className="truncate">{style?.name ?? "Save as style"}</span>
      </button>
      {open && (style
        ? <StyleDialog key={style._id} start={draftOfStyle(style)} style={style} useInGenerate onClose={() => setOpen(false)} />
        : <SaveImageStyle key={imageId} imageId={imageId} gen={gen} hideNegative={hideNegative} onClose={() => setOpen(false)} />)}
    </>
  );
}

function SaveImageStyle({ imageId, gen, hideNegative, onClose }: { imageId: string; gen: GenMeta; hideNegative: boolean; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { data: found, isError, refetch } = useStyleWords(imageId);
  return (
    <StyleDialog
      start={{
        name: "",
        checkpoint: gen.model!,
        loras: (gen.loras ?? []).map((l) => ({ name: l.name, strength: l.strength ?? 1 })),
        words: [],
        negative: gen.negative?.trim() ?? "",
        negativeOn: !!gen.negative?.trim(),
        negativeHidden: hideNegative,
        sampling: found?.sampling ?? {},
        samplingOn: true,
        cover: imageId,
        workflow: null,
      }}
      words={found ? wordsOfImage(gen.prompt, found) : null}
      retry={isError ? () => void refetch() : undefined}
      prompts={found?.prompts}
      onClose={onClose}
      onSaved={(s) => s && toast.push(`Saved ${s.name}`, {
        type: "success",
        action: { label: "Use in Generate", onClick: () => navigate(`/generate?style=${encodeURIComponent(s._id)}`) },
      })}
    />
  );
}
