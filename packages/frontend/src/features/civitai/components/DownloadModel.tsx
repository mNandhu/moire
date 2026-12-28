import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, X } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { formatBytes } from "@/lib/format";
import { DownloadBar } from "@/features/generate/components/BatchDownloads";
import { DownloadDialog } from "@/features/generate/components/DownloadDialog";
import { DOWNLOADS_KEY, downloadText, planDownloads, startDownload, stopDownload, underWay, type VersionDownload } from "@/features/generate/lib/downloads";
import { UseInGenerate } from "@/features/generate/components/models/UseInGenerate";
import { LORA_PRESETS_KEY } from "@/features/generate/lib/generate";
import { MODEL_NAMES_KEY } from "@/features/metadata/lib/modelNamesApi";
import { useModelName } from "../hooks/useModelName";
import type { CivitaiKind, CivitaiVersion } from "../lib/civitai";

/** What to do with a version that isn't installed: download it, seeing there
 * how far it is, or start on it in Generate, which downloads it when queued. */
export function DownloadModel({ kind, version, file, download: d }: {
  kind: CivitaiKind;
  version: CivitaiVersion;
  file: string;
  /** Its last one, if any. */
  download: VersionDownload | undefined;
}) {
  const qc = useQueryClient();
  const nameOf = useModelName();
  const put = (list: VersionDownload[]) => qc.setQueryData(DOWNLOADS_KEY, list);
  const plan = useMutation({ mutationFn: () => planDownloads([{ kind, name: file }]) });
  const start = useMutation({
    mutationFn: startDownload,
    onSuccess: (list) => {
      put(list);
      plan.reset();
      // It may go by another name from now on.
      void qc.invalidateQueries({ queryKey: MODEL_NAMES_KEY });
      void qc.invalidateQueries({ queryKey: LORA_PRESETS_KEY });
    },
  });
  const stop = useMutation({ mutationFn: stopDownload, onSuccess: put });
  const [asking, setAsking] = useState(false);
  const press = () => {
    start.reset();
    plan.mutate(undefined, {
      onSuccess: (p) => (p.items.some((i) => !i.coming) ? setAsking(true) : start.mutate({ kind, name: file })),
    });
  };
  // Done, until the page knows of the file.
  const going = d && (underWay(d) || d.state === "done") ? d : null;
  const name = going && nameOf(kind, going.name);
  const failed = (asking ? null : (plan.error ?? start.error)?.message) ?? stop.error?.message ?? (d?.state === "failed" ? d.error?.message : null);
  return (
    <div className="space-y-2">
      {going && name ? (
        <div className="flex min-h-11 items-center gap-2 rounded-lg bg-raised pl-3.5 pr-1.5">
          <div className="min-w-0 flex-1 text-xs">
            <span className="flex items-baseline justify-between gap-3">
              <span className="truncate text-neutral-100">{going.stopping ? "Cancelling" : going.state === "done" ? "Downloaded" : going.state === "running" ? "Downloading" : "Waiting"}</span>
              <span className="shrink-0 tabular-nums text-muted">{going.state === "running" && going.total ? downloadText(going) : going.size ? formatBytes(going.size) : null}</span>
            </span>
            <DownloadBar d={going} name={name} />
          </div>
          {underWay(going) && !going.for_batch && !going.stopping && (
            <Tooltip content="Cancel" bubble><Button size="iconSm" variant="ghost" aria-label="Cancel download" disabled={stop.isPending} onClick={() => stop.mutate(going._id)}><X size={15} /></Button></Tooltip>
          )}
        </div>
      ) : (
        <Button variant="primary" className="h-11 w-full" disabled={plan.isPending || start.isPending} onClick={press}>
          <Download size={17} /> Download
          {version.size && <span className="font-normal tabular-nums opacity-80">{formatBytes(version.size)}</span>}
        </Button>
      )}
      {!going?.stopping && <UseInGenerate second kind={kind} file={going?.name ?? file} pick={going ? undefined : { version: version.id }} />}
      {failed && <p role="alert" className="text-xs text-red-300 [overflow-wrap:anywhere]">{failed}</p>}
      {asking && plan.data && (
        <DownloadDialog plan={plan.data} busy={start.isPending} error={start.error?.message ?? null}
          onConfirm={([one]) => start.mutate(one, { onSuccess: () => setAsking(false) })} onClose={() => setAsking(false)} />
      )}
    </div>
  );
}
