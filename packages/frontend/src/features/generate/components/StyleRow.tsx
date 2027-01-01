import { useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import { Input, Tooltip } from "@/components/ui";
import { MoireMark } from "@/components/ui/Logo";
import { Popover } from "@/components/ui/Popover";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { cn } from "@/lib/cn";
import { fuzzyRank } from "@/lib/fuzzy";
import type { ComfyModels, Style } from "../lib/generate";
import { changesText, draftOfStyle, missingOf, type StyleDraft } from "../lib/styles";
import { LayerRow } from "./Layers";
import { EditPreset } from "./PresetPicker";
import { StyleDialog } from "./StyleDialog";

/** More than these want a search. */
const SEARCHED = 9;

function StyleCover({ style, small, className }: { style: Style; small?: boolean; className?: string }) {
  return (
    <span className={cn("block overflow-hidden bg-canvas", className)}>
      {style.cover
        ? <LibraryImage id={style.cover} known={style.thumb_url} size={small ? "small" : "thumb"} className="object-cover object-[50%_20%]" />
        : <span className="grid h-full place-items-center opacity-30"><MoireMark size={small ? 14 : 28} /></span>}
    </span>
  );
}

/** Generate's style: which one the draft is in, and what has changed of it. */
export function StyleRow({ styles, current, changes, models, draft, onUse, onNone, onUpdate, updating }: {
  styles: readonly Style[] | undefined;
  current: Style | undefined;
  /** The parts of it the draft has otherwise. */
  changes: readonly string[];
  models: ComfyModels | undefined;
  /** The draft as a style to save. */
  draft: () => StyleDraft;
  onUse: (s: Style, how?: "saved") => void;
  onNone: () => void;
  onUpdate: (s: Style) => void;
  updating: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<{ start: StyleDraft; style?: Style } | null>(null);
  const close = () => setOpen(false);
  const saveNew = () => {
    close();
    setDialog({ start: draft() });
  };
  const action = "rounded px-1 py-0.5 hover:bg-line hover:text-neutral-100 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:px-2";
  return (
    <LayerRow label="Style" part="style" footer={current && changes.length > 0 && (
      <div role="status" className="pb-0.5 text-xs">
        <p className="text-amber-200/90">{changesText(changes)}</p>
        <div className="-ml-1 mt-0.5 flex flex-wrap gap-x-2 text-muted">
          <button type="button" className={action} onClick={() => onUse(current)}>Reset</button>
          <button type="button" className={action} disabled={updating} onClick={() => onUpdate(current)}>Update</button>
          <button type="button" className={action} onClick={saveNew}>Save as new</button>
        </div>
      </div>
    )}>
      <button ref={anchor} type="button" aria-label={`Style: ${current?.name ?? "None"}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className={cn("-ml-1.5 flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 py-0.5 text-xs hover:bg-line hover:text-neutral-100 [@media(pointer:coarse)]:min-h-10", open && "bg-line", current ? "text-neutral-100" : "text-muted")}>
        {current && <StyleCover style={current} small className="h-7 w-7 shrink-0 rounded" />}
        <span className="min-w-0 text-left [overflow-wrap:anywhere]">{current?.name ?? "None"}</span>
        <ChevronDown size={14} aria-hidden className={cn("shrink-0 text-faint transition-transform", open && "rotate-180")} />
      </button>
      {current && <span className="-ml-2.5 shrink-0"><EditPreset of="style" onClick={() => setDialog({ start: draftOfStyle(current), style: current })} /></span>}
      <Popover anchor={anchor} open={open} onClose={close} label="Styles" takeFocus className="w-[26rem] p-2">
        <StyleTiles styles={styles ?? []} current={current} models={models} onPick={(s) => {
          close();
          onUse(s);
        }} />
        <div className="flex items-center justify-between gap-2 pt-1.5">
          <button type="button" onClick={saveNew} className={cn(action, "flex items-center gap-1.5 px-1.5 py-1 text-neutral-200")}><Plus size={13} /> Save current as style</button>
          {current && <button type="button" className={cn(action, "px-1.5 py-1 text-muted")} onClick={() => {
            close();
            onNone();
          }}>No style</button>}
        </div>
      </Popover>
      {dialog && <StyleDialog {...dialog} onClose={() => setDialog(null)} onSaved={(s) => {
        // Edited, what the draft has changed of it stays changed.
        if (s && !(dialog.style && changes.length)) onUse(s, "saved");
      }} />}
    </LayerRow>
  );
}

function StyleTiles({ styles, current, models, onPick }: { styles: readonly Style[]; current: Style | undefined; models: ComfyModels | undefined; onPick: (s: Style) => void }) {
  const nameOf = useModelName();
  const [query, setQuery] = useState("");
  if (!styles.length) return null;
  const q = query.trim();
  const shown = q ? fuzzyRank(q, styles, (s) => `${s.name} ${nameOf("checkpoint", s.checkpoint)}`, styles.length) : styles;
  return (
    <>
      {styles.length > SEARCHED && <Input aria-label="Find a style" placeholder="Find a style" value={query} onChange={(e) => setQuery(e.target.value)} className="mb-2 h-8 text-sm" />}
      <div className="grid max-h-[min(28rem,60vh)] grid-cols-3 gap-1.5 overflow-y-auto p-0.5">
        {shown.map((s) => {
          const missing = missingOf(s, models);
          const gone = [...(missing.checkpoint ? [nameOf("checkpoint", s.checkpoint)] : []), ...missing.loras.map((l) => nameOf("lora", l))];
          const tile = (
            <button key={s._id} type="button" aria-label={s.name} aria-pressed={s._id === current?._id} onClick={() => onPick(s)}
              className={cn("group relative block aspect-[3/4] w-full overflow-hidden rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-400", s._id === current?._id && "ring-2 ring-yellow-300/80")}>
              <StyleCover style={s} className={cn("h-full w-full transition-[filter] group-hover:brightness-110", gone.length > 0 && "opacity-50")} />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-2 pb-1.5 pt-8">
                <span className="line-clamp-2 text-xs font-medium text-neutral-50 [overflow-wrap:anywhere]">{s.name}</span>
                <span className={cn("block truncate text-2xs", gone.length ? "text-amber-300" : "text-neutral-300")}>{gone.length ? `${gone.length} not installed` : nameOf("checkpoint", s.checkpoint)}</span>
              </span>
            </button>
          );
          return gone.length ? <Tooltip key={s._id} content={`ComfyUI doesn't have ${gone.join(", ")}`} className="w-full">{tile}</Tooltip> : tile;
        })}
      </div>
      {!shown.length && <p className="py-6 text-center text-sm text-faint">No match</p>}
    </>
  );
}
