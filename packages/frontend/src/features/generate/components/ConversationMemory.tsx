import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Picker } from "@/components/ui/Picker";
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

export function UsedMemories({ ids, ignore, ignoreNext }: { ids: string[]; ignore?: () => void; ignoreNext: (id: string) => void }) {
  const { data } = useMemory();
  const forget = useForgetMemory();
  const used = data?.items.filter(item => ids.includes(item.id));
  return <details className="min-w-0 text-xs text-muted [overflow-wrap:anywhere]">
    <summary className="cursor-pointer">Used memories ({ids.length})</summary>
    {used?.map(item => <div key={item.id} className="flex flex-wrap items-center gap-1">
      <span>{item.image?.state === "hidden" || item.image?.state === "missing" ? "Unavailable example" : item.text}</span>
      <Button type="button" size="sm" variant="ghost" onClick={() => ignoreNext(item.id)}>Ignore for next turn</Button>
      <Button type="button" size="sm" variant="ghost" disabled={forget.isPending}
        onClick={() => forget.mutate(item.id)}>Forget</Button>
    </div>)}
    {used?.length === 0 && <p>These memories are no longer saved.</p>}
    {forget.error && <p role="alert">{llmErrorText(forget.error)}</p>}
    {ignore && <Button type="button" size="sm" variant="ghost" onClick={ignore}>Retry without these memories</Button>}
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
