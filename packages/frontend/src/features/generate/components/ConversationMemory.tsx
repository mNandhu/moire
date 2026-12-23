import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Picker } from "@/components/ui/Picker";
import { changesLine, splitUsed } from "@/features/llm/lib/advice";
import { useObservations } from "@/features/llm/lib/adviceApi";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { FACET_OPTIONS } from "@/features/llm/lib/memory";
import { useExampleSave, useForgetMemory, useMemory, type MemoryFacet } from "@/features/llm/lib/memoryApi";

export function SavedMemory({ id, created, undone }: { id: string; created: boolean; undone: () => void }) {
  const forget = useForgetMemory();
  if (!created) return <p role="status" className="text-xs text-muted">Already in Memory.</p>;
  return <p role="status" className="text-xs text-muted">
    Saved to Memory. This stays after deleting the thread.
    <Button type="button" variant="ghost" size="sm" pending={forget.isPending}
      onClick={() => forget.mutate(id, { onSuccess: undone })}>Undo</Button>
    {forget.error && <span role="alert">{llmErrorText(forget.error)}</span>}
  </p>;
}

// What was used, its buttons in line at the right, below it where there is no room.
const USED_ROW = "flex flex-wrap items-center gap-x-2";
const USED_TEXT = "min-w-0 flex-[1_1_12rem] py-1.5";
const USED_ACTIONS = "ml-auto flex shrink-0 -mr-3";

/** What a reply was given: the user's notes, and what trials in other
 * conversations showed, as they stand now. */
export function UsedMemories({ ids, thread, ignore, ignoreNext }: { ids: string[]; thread: string; ignore?: () => void; ignoreNext: (id: string) => void }) {
  const { data } = useMemory();
  const forget = useForgetMemory();
  // Looked up once opened: every reply of a long conversation can have some.
  const [open, setOpen] = useState(false);
  const { notes, observations } = splitUsed(ids);
  const trials = useObservations(observations, thread, open);
  const used = data?.items.filter(item => notes.includes(item.id));
  const tried = observations.length ? trials.data : [];
  const gone = used && tried ? ids.length - used.length - tried.length : 0;
  return <details className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer">Used memories ({ids.length})</summary>
    {used?.map(item => <div key={item.id} className={USED_ROW}>
      <span className={USED_TEXT}>{item.image?.state === "hidden" || item.image?.state === "missing" ? "Unavailable example" : item.text}</span>
      <span className={USED_ACTIONS}>
        <Button type="button" size="sm" variant="ghost" disabled={forget.isPending}
          onClick={() => forget.mutate(item.id)}>Forget</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => ignoreNext(item.id)}>Ignore for next turn</Button>
      </span>
    </div>)}
    {tried?.map(o => <div key={o.id} className={USED_ROW}>
      <span className={USED_TEXT}><span className="text-neutral-200">{changesLine(o)}</span> · {o.aspect && `${o.aspect}: `}{o.summary}</span>
      <span className={USED_ACTIONS}>
        <Button type="button" size="sm" variant="ghost" onClick={() => ignoreNext(o.id)}>Ignore for next turn</Button>
      </span>
    </div>)}
    {gone > 0 && <p className="py-1.5">{gone === ids.length ? "These memories are no longer saved."
      : gone === 1 ? "1 is no longer saved." : `${gone} are no longer saved.`}</p>}
    {trials.error && <p role="alert">{llmErrorText(trials.error)}</p>}
    {forget.error && <p role="alert">{llmErrorText(forget.error)}</p>}
    {ignore && <Button type="button" size="sm" variant="ghost" className="-ml-3" onClick={ignore}>Retry without these memories</Button>}
  </details>;
}

export function SaveExample({ image, initialOpen = false, onClose }: {
  image: string; initialOpen?: boolean; onClose?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [facet, setFacet] = useState<MemoryFacet>("");
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<{ id: string; created: boolean }>();
  const save = useExampleSave();
  if (saved) return <SavedMemory id={saved.id} created={saved.created} undone={() => setSaved(undefined)} />;
  if (!open) return <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>Save visual example</Button>;
  return <div className="space-y-1">
    <Picker aria-label="Example facet" options={FACET_OPTIONS} value={facet} onChange={value => setFacet(value as MemoryFacet)} />
    <input aria-label="What worked?" placeholder="What worked? (optional)" maxLength={500}
      value={text} onChange={e => setText(e.target.value)} className="w-full rounded border border-line bg-raised p-1" />
    <Button type="button" size="sm" pending={save.isPending}
      onClick={() => save.mutate({ image_id: image, text, facet }, { onSuccess: setSaved })}>
      Save example
    </Button>
    <Button type="button" size="sm" variant="ghost" onClick={() => { setOpen(false); onClose?.(); }}>Cancel</Button>
    {save.error && <p role="alert">{llmErrorText(save.error)}</p>}
  </div>;
}
