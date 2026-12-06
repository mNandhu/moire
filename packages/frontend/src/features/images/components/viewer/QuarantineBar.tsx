import { Ban } from "lucide-react";

/**
 * Across the stage's foot, over a quarantined image: the toolbar's pressed
 * Quarantine button is easy to miss. `bottom` is what the stage keeps clear
 * there (the filmstrip, the phone sheet's peek).
 */
export function QuarantineBar({ bottom, onRestore }: { bottom: string; onRestore: () => void }) {
  return (
    <div
      role="note"
      className="absolute inset-x-0 z-40 flex items-center justify-center gap-3 border-t border-red-400/25 bg-red-950/80 py-2 text-sm text-red-200 backdrop-blur-sm"
      style={{ bottom }}
    >
      <Ban className="h-4 w-4" aria-hidden />
      Quarantined image
      <button
        type="button"
        onClick={onRestore}
        aria-label="Restore image"
        className="rounded-md px-2 py-0.5 font-medium text-white underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400"
      >
        Restore
      </button>
    </div>
  );
}
