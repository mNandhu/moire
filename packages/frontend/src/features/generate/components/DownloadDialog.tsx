import { useState } from "react";
import { Button, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/Dialog";
import { formatBytes, plural } from "@/lib/format";
import type { AskedDownload, DownloadPlan } from "@/features/generate/lib/downloads";

/** Asked before queueing a batch whose models ComfyUI has to download first,
 * with the name each goes by from then on. */
export function DownloadDialog({ plan, queue, busy, error, onConfirm, onClose }: {
  plan: DownloadPlan;
  /** What follows, "Queue 4 images"; without it, nothing does. */
  queue?: string;
  busy: boolean;
  /** Why the last press did nothing. */
  error: string | null;
  onConfirm: (asked: AskedDownload[]) => void;
  onClose: () => void;
}) {
  const [names, setNames] = useState<readonly string[]>(() => plan.items.map((i) => i.save_as));
  const fresh = plan.items.filter((i) => !i.coming);
  const size = fresh.reduce((n, i) => n + (i.size ?? 0), 0);
  const absent = plan.missing_nodes.length > 0;
  const nameless = plan.items.some((i, k) => !i.coming && !names[k].trim());
  return (
    <Dialog open onClose={onClose} className="max-w-lg" labelledBy="download-title"
      title={`Download ${plural(fresh.length, "model")}${size ? `, ${formatBytes(size)}` : ""}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="download-form" variant="primary" disabled={busy || absent || nameless}>{queue ? `Download and ${queue.charAt(0).toLowerCase()}${queue.slice(1)}` : "Download"}</Button>
        </>
      }>
      {absent && (
        <p role="alert" className="mb-4 text-sm text-amber-200">
          {plan.pack
            ? <>ComfyUI doesn't have CivitAI's node pack, which downloads them. <a href={plan.pack} target="_blank" rel="noopener noreferrer" className="underline hover:text-amber-100">Get the node pack</a></>
            : `ComfyUI doesn't have ${plan.missing_nodes.join(", ")}, which the download workflow uses.`}
        </p>
      )}
      <form id="download-form" onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !absent && !nameless) onConfirm(plan.items.map((i, k) => ({ kind: i.kind, name: i.name, ...(i.coming ? {} : { save_as: names[k].trim() }) })));
      }}>
        <ul className="space-y-4">
          {plan.items.map((i, k) => i.coming ? null : (
            <li key={i.name} className="flex items-center gap-3">
              <span className="h-[4.5rem] w-12 shrink-0 overflow-hidden rounded-md bg-raised">
                {i.thumb && <img src={i.thumb} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}
              </span>
              <label className="min-w-0 flex-1">
                <span className="mb-1 flex items-baseline justify-between gap-3 text-xs text-muted">
                  <span>Save as</span>
                  <span className="shrink-0 tabular-nums">{i.size ? formatBytes(i.size) : null}</span>
                </span>
                <Input value={names[k]} maxLength={120} autoComplete="off" aria-label={`Save ${i.save_as || "this model"} as`}
                  onChange={(e) => setNames((all) => all.map((n, j) => (j === k ? e.target.value : n)))} />
              </label>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      </form>
    </Dialog>
  );
}
