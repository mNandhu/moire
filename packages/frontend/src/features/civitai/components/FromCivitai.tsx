import { X } from "lucide-react";
import { Button } from "@/components/ui";
import type { FromCivitai as From } from "@/features/generate/lib/generateForm";

/** Generate's "From a CivitAI image" strip, until cleared. */
export function FromCivitai({ from, onClear }: { from: From; onClear: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
      <img src={from.thumb} alt="" referrerPolicy="no-referrer" className="h-14 w-10 shrink-0 rounded-md object-cover" />
      <div className="min-w-0 text-sm">
        <a href={from.page} target="_blank" rel="noopener noreferrer" className="text-neutral-50 hover:underline">From a CivitAI image</a>
        {from.by && <p className="truncate text-xs text-muted">by {from.by}</p>}
      </div>
      <Button size="iconSm" variant="ghost" className="ml-auto" aria-label="Clear" onClick={onClear}><X size={16} /></Button>
    </div>
  );
}
