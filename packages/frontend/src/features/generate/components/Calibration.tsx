import { useModelName } from "@/features/civitai/hooks/useModelName";
import type { NameOf } from "@/features/metadata/lib/modelNames";
import { createContext, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { type PickerList } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { preloadablePage } from "@/lib/lazyPage";
import type { QueueBody } from "../lib/generate";
import { deleteFinding, dismissOffer, findingsKey, SETTING, useFindings, valueText, type Finding, type Run } from "../lib/runs";
import type { Picked } from "./RunCard";
import { IconButton } from "./Segments";

/** Where a calibration can be started and its findings used: around the
 * places in Generate that show a checkpoint's profile. */
type Host = {
  workflow: string;
  open: (checkpoint: string | null) => void;
  use: (values: Picked, checkpoint: string | null) => void;
};
const HostContext = createContext<Host | null>(null);
export const useCalibration = () => useContext(HostContext);

/** Read when first opened. */
const { Page: CalibrationPanel, preload: preloadCalibration } = preloadablePage(() => import("./CalibrationPanel"));
export { preloadCalibration };

export type HostProps = {
  workflow: string;
  /** The draft as it would be queued, on this checkpoint. */
  body: (checkpoint: string | null) => QueueBody;
  checkpoints: readonly string[];
  /** Why none can start from here. */
  blocked?: string | null;
  thread: string | null;
  private: boolean;
  /** The name of the conversation a run is in. */
  where: (thread: string | null) => string | undefined;
  started: (run: Run) => void;
  use: Host["use"];
  children: ReactNode;
};

export function CalibrationHost({ children, ...props }: HostProps) {
  const [open, setOpen] = useState<{ checkpoint: string | null }>();
  const { workflow, use } = props;
  const show = useCallback((checkpoint: string | null) => setOpen({ checkpoint }), []);
  const host = useMemo(() => ({ workflow, use, open: show }), [workflow, use, show]);
  return (
    <HostContext.Provider value={host}>
      {children}
      {open && <Suspense fallback={null}><CalibrationPanel {...props} checkpoint={open.checkpoint} close={() => setOpen(undefined)} /></Suspense>}
    </HostContext.Provider>
  );
}

const triedText = (f: Finding, nameOf: NameOf) => f.tried.map(t => valueText(t.value, nameOf)).join(", ");

/** What was found for a checkpoint in this workflow, and the way to a
 * calibration; the first time, an offer that can be turned down. In a list
 * (`list`), it is closed before anything opens. */
export function CheckpointFindings({ checkpoint, workflow, list }: { checkpoint: string | null; workflow: string; list?: PickerList }) {
  const nameOf = useModelName();
  const host = useCalibration();
  const mine = host?.workflow === workflow;
  const { data } = useFindings(workflow, checkpoint, mine);
  const qc = useQueryClient();
  const touch = useMediaQuery(TOUCH);
  const again = () => { void qc.invalidateQueries({ queryKey: findingsKey(workflow, checkpoint) }); list?.focus(); };
  const dismiss = useMutation({ mutationFn: () => dismissOffer(workflow, checkpoint), onSuccess: again });
  const remove = useMutation({ mutationFn: deleteFinding, onSuccess: again });
  if (!host || !mine || !data) return null;
  const size = touch ? "h-10" : "h-7";
  const leave = (then: () => void) => () => { list?.close(); then(); };
  const calibrate = leave(() => host.open(checkpoint));
  return (
    <section aria-label="Calibration" className="mt-3 first:mt-0">
      {(data.findings.length > 0 || data.offer) && <h4 className="mb-1 text-2xs text-faint">{data.findings.length ? "You picked" : "Not calibrated yet"}</h4>}
      <ul className="space-y-1">
        {data.findings.map(f => (
          <li key={f.id} className="flex items-center gap-2">
            <Tooltip content={`Among ${triedText(f, nameOf)}`} className="min-w-0 flex-1">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="text-neutral-100">{SETTING[f.setting]} {valueText(f.pick.value, nameOf)}</span>
                <span className="text-faint"> · one prompt, one seed{f.outdated && ", workflow edited since"}</span>
              </span>
            </Tooltip>
            <Button size="sm" className={cn("shrink-0 px-2", size)} aria-label={`Use ${SETTING[f.setting]} ${valueText(f.pick.value, nameOf)}`}
              onClick={leave(() => host.use([{ setting: f.setting, value: f.pick.value }], checkpoint))}>Use</Button>
            <IconButton name="Remove" icon={X} onClick={() => remove.mutate(f.id)} />
          </li>
        ))}
      </ul>
      <div className={cn("flex items-center gap-1", data.findings.length > 0 && "mt-1.5")}>
        <Button size="sm" variant={data.offer ? "secondary" : "ghost"} className={cn("px-2", size, !data.offer && "-ml-2")} onClick={calibrate}>Calibrate</Button>
        {data.offer && <Button size="sm" variant="ghost" className={cn("px-2", size)} onClick={() => dismiss.mutate()}>Dismiss</Button>}
      </div>
      {(dismiss.error ?? remove.error) && <p role="alert" className="text-red-300">{(dismiss.error ?? remove.error)!.message}</p>}
    </section>
  );
}
