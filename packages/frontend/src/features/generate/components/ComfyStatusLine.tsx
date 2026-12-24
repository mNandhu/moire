import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import { STATUS_KEY, testConnection, useComfySettings, useComfyStatus } from "@/features/generate/lib/generate";
import { RotateCw } from "lucide-react";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * One status for generating: a dot and a word ("Ready", "Generating",
 * "Needs a test run", "Unreachable"), then where ComfyUI is. Red with Retry
 * and Settings when it is down. `ready` is whether the Generator has passed
 * its test run; leave it out where that doesn't apply ("Connected"). `short`:
 * on a phone, only the dot unless something needs doing.
 */
export function ComfyStatusLine({ withActions = true, ready, dot, short }: { dot?: boolean; short?: boolean; withActions?: boolean; ready?: boolean }) {
  const qc = useQueryClient();
  const { data: status } = useComfyStatus();
  const { data: settings } = useComfySettings();
  const retry = useMutation({
    mutationFn: testConnection,
    onSettled: () => qc.invalidateQueries({ queryKey: STATUS_KEY }),
  });
  if (!status?.configured) return null;
  const down = !status.connected;
  const address = (settings?.address ?? "").replace(/^https?:\/\//, "");
  const [tone, label] = down
    ? (["bg-red-500", "Unreachable"] as const)
    : status.busy
      ? (["bg-amber-400 animate-pulse", "Generating"] as const)
      : ready === false
        ? (["bg-amber-400", "Needs a test run"] as const)
        : (["bg-emerald-400", ready ? "Ready" : "Connected"] as const);
  const quiet = short && !down && (status.busy || ready !== false);
  if (dot) return <Tooltip bubble content={label} className="shrink-0"><span role="img" aria-label={label} className={cn("size-2 rounded-full", tone)} /></Tooltip>;
  return (
    <div role={down ? "alert" : undefined} className="flex min-w-0 items-center gap-2 text-sm">
      <span className={cn("h-2 w-2 shrink-0 rounded-full", tone)} />
      <div className={cn("flex min-w-0 items-baseline gap-2 whitespace-nowrap", quiet && "max-sm:sr-only")}>
        <Tooltip content={down ? status.error : undefined} className="shrink-0">
          <span className={down ? "text-red-200" : "text-neutral-100"}>{label}</span>
        </Tooltip>
        {/* A long address gives way, not the page's width. */}
        <span className="hidden min-w-0 truncate text-faint sm:inline">
          ComfyUI <span className="font-mono">{address}</span>
        </span>
      </div>
      {down && withActions && (
        <>
          <button
            type="button"
            onClick={() => retry.mutate()}
            disabled={retry.isPending}
            aria-label="Retry"
            className="-mx-1 shrink-0 rounded-md p-1 text-muted hover:bg-raised hover:text-neutral-100 disabled:opacity-60"
          >
            <RotateCw size={14} className={cn(retry.isPending && "animate-spin")} />
          </button>
          <Link to="/settings?section=comfyui" className="shrink-0 text-xs text-muted hover:text-neutral-100">
            Settings
          </Link>
        </>
      )}
    </div>
  );
}
