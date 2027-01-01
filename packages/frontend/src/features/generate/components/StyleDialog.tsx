import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Wand2 } from "lucide-react";
import { Button, Checkbox, Input, Tooltip } from "@/components/ui";
import { Dialog, DialogFooter } from "@/components/ui/Dialog";
import { MoireMark } from "@/components/ui/Logo";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { LibraryImage } from "@/features/images/components/LibraryImage";
import { formatWeight } from "@/features/tags/lib/tags";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { STYLES_KEY, createStyle, deleteStyle, keepStyle, restoreStyle, updateStyle, type Style, type StyleBody } from "../lib/generate";
import { splitWords } from "../lib/generateForm";
import { samplingLabel } from "../lib/sampling";
import { wordOf, type StyleDraft, type Word } from "../lib/styles";
import { BreakableName } from "./BreakableName";

function Part({ label, aside, children }: { label: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label}>
      <div className="mb-1.5 flex min-h-5 items-center justify-between gap-3">
        <h3 className="text-xs font-medium text-muted">{label}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Save a style, or (`style`) edit one. Mount it only while open. Its words
 * are lit in the prompt they came from. */
export function StyleDialog({ start, style, words: offered, retry, prompts, useInGenerate, onClose, onSaved }: {
  start: StyleDraft;
  style?: Style;
  /** In place of the start's, once they are read; null until then. */
  words?: Word[] | null;
  /** Reads them again, once that failed. */
  retry?: () => void;
  /** How many prompts a word's `seen` is of. */
  prompts?: number;
  /** Offers Generate in this style. */
  useInGenerate?: boolean;
  onClose: () => void;
  /** Null once deleted. */
  onSaved?: (s: Style | null) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const nameOf = useModelName();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(start.name);
  const [loras, setLoras] = useState(() => start.loras.map((l) => ({ ...l, on: true })));
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<Word[]>([]);
  const [typed, setTyped] = useState("");
  const [negativeOn, setNegativeOn] = useState(start.negativeOn);
  const [samplingOn, setSamplingOn] = useState(start.samplingOn);

  const read = offered === undefined ? start.words : offered;
  const words = read && [...read, ...added].map((w) => ({ ...w, on: flipped[w.text] ?? w.on }));
  const body: StyleBody = {
    name: name.trim(),
    checkpoint: start.checkpoint,
    loras: loras.filter((l) => l.on).map((l) => ({ name: l.name, strength: l.strength })),
    words: [...(words ?? []).filter((w) => w.on).map((w) => w.text), ...splitWords(typed)].join(", "),
    negative: negativeOn ? start.negative : null,
    sampling: samplingOn && Object.keys(start.sampling).length ? start.sampling : null,
    cover: start.cover,
    workflow: start.workflow,
  };
  const [opened] = useState(() => JSON.stringify(body));
  const changed = JSON.stringify(body) !== opened;

  const done = (s: Style | null) => {
    if (s) keepStyle(qc, s);
    void qc.invalidateQueries({ queryKey: STYLES_KEY });
    onClose();
    onSaved?.(s);
  };
  const fail = (e: Error) => toast.push(errorText(e), "error");
  const saving = useMutation({
    // The cover of one without its own is the best of its images: not its to keep.
    mutationFn: () => (style ? updateStyle(style._id, { ...body, cover: undefined, workflow: undefined }) : createStyle(body)),
    onSuccess: done,
    onError: fail,
  });
  const deleting = useMutation({
    mutationFn: () => deleteStyle(style!._id),
    onSuccess: () => {
      toast.push(`Deleted ${style!.name}`, { action: { label: "Undo", onClick: () => {
        void restoreStyle(style!._id).then(() => qc.invalidateQueries({ queryKey: STYLES_KEY }), fail);
      } } });
      done(null);
    },
    onError: fail,
  });
  const canSave = !!body.name && !!words && !!body.checkpoint;
  const add = () => {
    const has = new Set((words ?? []).map((w) => w.label.toLowerCase()));
    const fresh = splitWords(typed).map((w) => wordOf(w, true));
    // One already there is lit instead.
    const there = fresh.filter((w) => has.has(w.label.toLowerCase())).map((w) => w.label.toLowerCase());
    setFlipped((f) => ({ ...f, ...Object.fromEntries((words ?? []).filter((w) => there.includes(w.label.toLowerCase())).map((w) => [w.text, true])) }));
    setAdded((a) => [...a, ...fresh.filter((w) => !has.has(w.label.toLowerCase()))]);
    setTyped("");
  };
  const light = start.cover && <LibraryImage id={start.cover} className="scale-110 object-cover opacity-25 blur-3xl saturate-150" />;

  return (
    <Dialog
      open
      onClose={onClose}
      title={style ? "Edit style" : "Save as style"}
      titleAction={style && useInGenerate && (
        <Button size="sm" variant="ghost" disabled={changed} onClick={() => {
          onClose();
          navigate(`/generate?style=${encodeURIComponent(style._id)}`);
        }}><Wand2 size={14} /> Use in Generate</Button>
      )}
      className="max-w-4xl"
      initialFocusRef={field}
      backdrop={light}
      footer={
        <DialogFooter onCancel={onClose} onConfirm={() => saving.mutate()} disabled={!canSave} pending={saving.isPending}
          start={style && (
            <Button variant="ghost" className="text-red-300" onClick={() => deleting.mutate()} pending={deleting.isPending}>Delete</Button>
          )} />
      }
    >
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-[15rem_minmax(0,1fr)]">
        <div className="relative overflow-hidden rounded-lg bg-canvas/60 max-md:h-40 md:aspect-[2/3]">
          {start.cover
            ? <LibraryImage id={start.cover} className="object-cover object-[50%_20%]" />
            : <span className="grid h-full place-items-center opacity-30"><MoireMark size={44} /></span>}
        </div>
        <div className="min-w-0 space-y-4">
          <Input ref={field} aria-label="Style name" placeholder="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canSave && !saving.isPending) saving.mutate();
            }} />
          <Part label="Models">
            <ul className="divide-y divide-line rounded-lg border border-line bg-canvas/60 text-sm">
              <li className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 text-neutral-100"><BreakableName name={nameOf("checkpoint", start.checkpoint)} /></span>
                <span className="shrink-0 text-xs text-faint">Checkpoint</span>
              </li>
              {loras.map((l, i) => {
                const set = (patch: Partial<typeof l>) => setLoras((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                const shown = nameOf("lora", l.name);
                return (
                  <li key={l.name} className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5">
                    <Checkbox checked={l.on} onChange={(on) => set({ on })} className="min-w-0" label={<span className={cn(!l.on && "text-faint")}><BreakableName name={shown} /></span>} />
                    <span className={cn("shrink-0", !l.on && "invisible")}>
                      <NumberStepper small hideLabel label={`${shown} strength`} value={l.strength} step={0.05} min={-5} max={5} onChange={(strength) => set({ strength })} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </Part>
          <Part label="Style words" aside={words && <span className="text-xs tabular-nums text-faint">{words.filter((w) => w.on).length} of {words.length}</span>}>
            <div className="rounded-lg border border-line bg-canvas/60 px-2 py-1.5 focus-within:border-brand-500/70">
              {words ? (
                <div className="flex max-h-56 flex-wrap gap-x-0.5 gap-y-0.5 overflow-y-auto py-0.5">
                  {words.map((w) => <WordToggle key={w.text} word={w} prompts={prompts} onToggle={() => setFlipped((f) => ({ ...f, [w.text]: !w.on }))} />)}
                </div>
              ) : retry ? (
                <div role="alert" className="flex items-center justify-between gap-2 px-1.5 text-sm text-red-300">
                  Couldn't read the prompt <Button size="sm" variant="ghost" onClick={retry}>Try again</Button>
                </div>
              ) : (
                <div aria-busy="true" aria-label="Loading words" className="flex flex-wrap gap-1.5 py-1">
                  {["w-16", "w-28", "w-14", "w-24", "w-32", "w-20", "w-12"].map((w) => <Skeleton key={w} className={cn("h-5 rounded", w)} />)}
                </div>
              )}
              <input aria-label="Add a style word" placeholder="Add a word" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={add}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== ",") return;
                  e.preventDefault();
                  add();
                }}
                className="h-7 w-full border-0 bg-transparent px-1.5 text-sm text-neutral-100 outline-none placeholder:text-faint focus-visible:shadow-none" />
            </div>
          </Part>
          {(start.negative || samplingLabel(start.sampling)) && (
            <div className="space-y-2.5">
              {start.negative && (
                <Checkbox checked={negativeOn} onChange={setNegativeOn} label="Negative"
                  hint={<span className={cn("line-clamp-2 [overflow-wrap:anywhere]", start.negativeHidden && "select-none blur-sm")} aria-hidden={start.negativeHidden}>{start.negative}</span>} />
              )}
              {samplingLabel(start.sampling) && (
                <Checkbox checked={samplingOn} onChange={setSamplingOn} label="Sampling" hint={samplingLabel(start.sampling)} />
              )}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

function WordToggle({ word: w, prompts, onToggle }: { word: Word; prompts?: number; onToggle: () => void }) {
  const button = (
    <button type="button" aria-pressed={w.on} aria-label={w.hidden ? "Hidden word" : undefined} onClick={onToggle}
      className={cn("max-w-full rounded px-1.5 py-0.5 text-left text-sm transition-colors [overflow-wrap:anywhere] [@media(pointer:coarse)]:py-1.5",
        w.on ? "bg-brand-500/20 text-brand-100 hover:bg-brand-500/30" : "text-faint hover:bg-line hover:text-neutral-200")}>
      <span className={cn(w.hidden && "select-none blur-sm")}>{w.label}</span>
      {w.weight != null && <> <span className="text-2xs tabular-nums opacity-70">{formatWeight(w.weight)}</span></>}
    </button>
  );
  // One prompt says nothing of what repeats.
  return w.seen && prompts && prompts > 1
    ? <Tooltip content={`In ${w.seen} of ${prompts} prompts with these models`} bubble>{button}</Tooltip>
    : button;
}
