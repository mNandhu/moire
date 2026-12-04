import { ArrowUpCircle, CheckCircle2 } from "lucide-react";
import { Section } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { MoireMark } from "@/components/ui/Logo";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToast } from "@/components/ui/Toasts";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/api";
import { UpdateDetails } from "@/features/update/components/UpdateNotice";
import { checkedAgo, useCheckNow, useSetUpdateCheck, useVersionStatus, type VersionStatus } from "@/features/update/lib/version";

const INSTALLED: Record<VersionStatus["install_kind"], string> = {
  checkout: "Running from a source checkout",
  docker: "Running in Docker",
  uv: "Installed with uv",
  pipx: "Installed with pipx",
  pip: "Installed with pip",
};

/** Where this copy stands: up to date, a release waiting, or not checking. */
function standing(s: VersionStatus): { text: string; tone: "ok" | "new" | "quiet" } | null {
  if (s.update_available) return { text: "Update available", tone: "new" };
  if (!s.can_check) return null;
  if (!s.enabled) return { text: "Not checking for updates", tone: "quiet" };
  return s.checked_at ? { text: "Up to date", tone: "ok" } : null;
}

/** Settings > About: this copy of Moiré (its mark, version and how it was
 * installed, with a waiting update in place), then the daily check's switch
 * (not in a source checkout, which never checks). */
export function AboutSection() {
  const { data: status } = useVersionStatus();
  const setCheck = useSetUpdateCheck();
  const checkNow = useCheckNow();
  const { push } = useToast();

  if (!status) return <Skeleton className="h-40 w-full rounded-xl" />;

  const toggle = (on: boolean) => setCheck.mutate(on, { onError: (e) => push(errorText(e), "error") });
  const stand = standing(status);

  return (
    <div className="space-y-8">
      <div className="relative overflow-hidden rounded-xl border border-line bg-canvas/90">
        {/* The mark, large and faint, off the panel's right edge: its light. */}
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 opacity-[0.05]">
          <MoireMark size={360} />
        </div>
        <div
          aria-hidden
          className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-brand-500/15 blur-3xl"
        />
        <div className="relative flex items-center gap-5 px-6 py-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="text-2xl font-semibold tracking-tight text-neutral-50">Moiré</h3>
              <span className="text-sm text-neutral-400">Version {status.current}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-400">
              <span>{INSTALLED[status.install_kind]}</span>
              {stand && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5",
                    stand.tone === "ok" && "text-emerald-300/90",
                    stand.tone === "new" && "text-brand-200",
                  )}
                >
                  <span aria-hidden className="text-line-strong">·</span>
                  {stand.tone === "ok" && <CheckCircle2 size={14} />}
                  {stand.tone === "new" && <ArrowUpCircle size={14} />}
                  {stand.text}
                </span>
              )}
            </div>
          </div>
        </div>
        {status.update_available && (
          <div className="relative border-t border-brand-400/25 bg-brand-600/[0.07] px-6 py-5">
            <UpdateDetails status={status} showCurrent={false} />
          </div>
        )}
      </div>

      {status.can_check && (
        <div>
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-neutral-200">
            <ArrowUpCircle size={15} className="text-brand-300" />
            Updates
          </h2>
          <Section
            title={
              <Tooltip content="Asks PyPI once a day. Nothing about this computer is sent.">
                <span className="cursor-help underline decoration-line-strong decoration-dotted underline-offset-[3px]">
                  Check for updates
                </span>
              </Tooltip>
            }
            description={status.enabled && status.checked_at ? `Last checked ${checkedAgo(status.checked_at)}.` : undefined}
          >
            <div className="flex h-full items-center justify-end gap-3">
              {status.enabled && (
                <Button
                  size="sm"
                  variant="ghost"
                  pending={checkNow.isPending}
                  onClick={() => checkNow.mutate(undefined, { onError: (e) => push(errorText(e), "error") })}
                >
                  Check now
                </Button>
              )}
              <Switch on={status.enabled} onChange={toggle} aria-label="Check for updates" />
            </div>
          </Section>
        </div>
      )}
    </div>
  );
}
