import type { ReactNode } from "react";
import { Section } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { taskPct } from "@/features/activity/lib/backgroundTasks";
import { formatBytes } from "@/lib/format";
import type { OptionalModelCommand, OptionalModelStatus } from "@/features/ai/lib/ai";

/**
 * A settings part around a small model that downloads only when asked: the
 * offer (or why the last try failed), the download with its progress, and
 * `children` once it is there.
 */
export function OptionalModelPart({
  id,
  title,
  description,
  name,
  without,
  status,
  run,
  busy,
  children,
}: {
  /** The part's id in the registry. */
  id: string;
  title: string;
  description: string;
  /** What the model is called in a sentence: "face model". */
  name: string;
  /** What happens without it. */
  without: string;
  status: OptionalModelStatus | undefined;
  run: (command: OptionalModelCommand) => Promise<unknown>;
  /** What it is doing now, beside "Downloaded". */
  busy?: ReactNode;
  children: ReactNode;
}) {
  const dl = status?.download;
  const done = dl?.done ?? 0;
  const total = dl?.total ?? 0;
  return (
    <SettingsPart id={id} ready={!!status}>
      <Section title={title} description={description}>
        {!status ? (
          <div className="text-sm text-faint">Loading…</div>
        ) : dl?.status === "downloading" ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-neutral-200">
                Downloading the {name}
                {total > 0 && (
                  <span className="text-muted tabular-nums">
                    {" "}
                    · {formatBytes(done)} of {formatBytes(total)}
                  </span>
                )}
              </span>
              <Button size="sm" onClick={() => void run("download-cancel")} disabled={dl.cancel_requested}>
                Cancel
              </Button>
            </div>
            <ProgressBar
              value={taskPct(dl) ?? 0}
              aria-label={`${name[0].toUpperCase()}${name.slice(1)} download progress`}
            />
          </div>
        ) : status.downloaded ? (
          <div className="space-y-3">
            <div className="text-sm text-neutral-200">
              Downloaded
              {busy}
            </div>
            {children}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-muted">
              {dl?.status === "error" ? (
                <span className="text-red-300">Download failed{dl.error ? `: ${dl.error}` : ""}</span>
              ) : (
                `Not downloaded. ${without}`
              )}
            </div>
            <Button size="sm" variant="primary" onClick={() => void run("download")}>
              {dl?.status === "error" ? "Retry" : "Download"}
            </Button>
          </div>
        )}
      </Section>
    </SettingsPart>
  );
}
