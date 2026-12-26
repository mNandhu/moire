import { useState } from "react";
import { Badge, Button } from "@/components/ui";
import { errorText } from "@/lib/api";
import { scopeText } from "../lib/memory";
import type { Memory, MemoryFields } from "../lib/memoryApi";
import { saidIn, useDismissPattern, useSavePattern, type PatternOffer } from "../lib/patternsApi";
import { Editor } from "./MemoryEditor";

/** A note offered from what the user said in several conversations: save it
 * as it is, edit it first, or dismiss it for good. */
export function PatternCard({ offer, saved }: { offer: PatternOffer; saved?: (note: Memory & { created: boolean }) => void }) {
  const save = useSavePattern();
  const dismiss = useDismissPattern();
  const as = { text: offer.text, scope: offer.scope, scope_key: offer.scope_key, facet: offer.replaces?.facet ?? "" } as MemoryFields;
  const [draft, setDraft] = useState<MemoryFields>();
  const pending = save.isPending || dismiss.isPending;
  const failed = save.error ?? dismiss.error;
  // Not `mutate`'s own callback: the list is read again first, and this card
  // is gone with its offer by then. A failure shows from `save.error`.
  const keep = (fields: MemoryFields) => void save.mutateAsync({ ...fields, id: offer.id }).then(saved, () => undefined);
  return (
    <div role="group" aria-label="Suggested note" className="space-y-2 rounded-xl border border-line-strong bg-surface px-3.5 py-3">
      <p className="text-xs text-muted">{offer.replaces ? "Replace a saved note?" : "Remember this for next time?"}</p>
      {offer.replaces && <p className="text-sm text-muted line-through [overflow-wrap:anywhere]">{offer.replaces.text}</p>}
      {draft
        ? <Editor value={draft} onChange={setDraft} onCancel={() => setDraft(undefined)} onSave={() => keep(draft)} pending={pending} />
        : <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <p className="min-w-0 text-sm text-neutral-100 [overflow-wrap:anywhere]">{offer.text}</p>
          {offer.scope !== "global" && <Badge tone="neutral" className="max-w-full [overflow-wrap:anywhere]">{scopeText(offer)}</Badge>}
        </div>}
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <details className="min-w-0 flex-[1_1_12rem] text-xs text-muted [overflow-wrap:anywhere]">
          <summary className="cursor-pointer py-1.5">{saidIn(offer)}</summary>
          <ul className="space-y-1 pb-1">
            {offer.said.map((s, i) => <li key={i}><span className="text-neutral-200">{s.text}</span> · {s.name || "Untitled"}</li>)}
          </ul>
        </details>
        {!draft && <div className="ml-auto flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => dismiss.mutate(offer.id)}>Dismiss</Button>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(as)}>Edit</Button>
          <Button size="sm" pending={save.isPending} disabled={pending} onClick={() => keep(as)}>{offer.replaces ? "Replace" : "Save"}</Button>
        </div>}
      </div>
      {failed && <p role="alert" className="text-xs text-red-300">{errorText(failed)}</p>}
    </div>
  );
}
