import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Picker, type PickerList } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { cn } from "@/lib/cn";
import { etaLabel } from "@/lib/format";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { CFG_RANGE, STEPS_RANGE } from "../lib/generationLimits";
import type { QueueBody } from "../lib/generate";
import {
  deleteFinding, dismissOffer, findingsKey, limitFor, planSweep, RunActiveError, RUNS_KEY, sameValue, SETTING, useActiveRun, useFindings, useStartRun, valueText,
  type Finding, type Run, type Setting, type SettingValue,
} from "../lib/runs";
import { ActiveRun, Chip, LimitPicker, PanelRow } from "./RunParts";
import type { Picked } from "./RunCard";
import { IconButton, TOUCH } from "./Segments";

/** Where a calibration can be started and its findings used: around the
 * places in Generate that show a checkpoint's profile. */
type Host = {
  workflow: string;
  open: (checkpoint: string | null) => void;
  use: (values: Picked, checkpoint: string | null) => void;
};
const HostContext = createContext<Host | null>(null);
export const useCalibration = () => useContext(HostContext);

type HostProps = {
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
      {open && <Panel {...props} checkpoint={open.checkpoint} close={() => setOpen(undefined)} />}
    </HostContext.Provider>
  );
}

type Entry = { value: SettingValue; on: boolean };
/** The most values a setting takes. */
const MAX_VALUES = 12;
/** Images on top of the plan's, for a closer look at one or two values. */
const CLOSER = 2;
const RANGE = { cfg: CFG_RANGE, steps: STEPS_RANGE };
/** Tried unless taken off. Samplers are there to add. */
const ON: Setting[] = ["cfg", "steps"];

function Panel({ checkpoint, body: build, checkpoints, blocked, thread, private: isPrivate, where, started, close }: Omit<HostProps, "children"> & { checkpoint: string | null; close: () => void }) {
  // As it was when opened: the panel is over the draft.
  const [body] = useState(() => build(checkpoint));
  const [wasSecret] = useState(isPrivate);
  const secret = isPrivate || wasSecret;
  const touch = useMediaQuery(TOUCH);
  // The rows are still being read: not Cancel first.
  const content = useRef<HTMLDivElement>(null);
  const [edited, setEdited] = useState<Partial<Record<Setting, Entry[]>>>({});
  const [limit, setLimit] = useState<number>();
  const [error, setError] = useState("");
  const proposed = useQuery({
    queryKey: [...RUNS_KEY, "plan", "sweep", JSON.stringify(body)], queryFn: ({ signal }) => planSweep({ body }, signal),
    staleTime: 0, gcTime: 0, retry: false, enabled: !secret,
  });
  const entries = (s: Setting): Entry[] => edited[s] ?? (proposed.data?.settings.find(x => x.setting === s)?.values ?? []).map(value => ({ value, on: ON.includes(s) }));
  const rows = (proposed.data?.settings ?? []).filter(s => !s.why && (s.setting !== "checkpoint" || checkpoints.length > 1));
  const stages = rows.map(s => ({ setting: s.setting, values: entries(s.setting).filter(e => e.on).map(e => e.value) })).filter(s => s.values.length);
  const plan = useQuery({
    queryKey: [...RUNS_KEY, "plan", "sweep", JSON.stringify(body), JSON.stringify(stages)], queryFn: ({ signal }) => planSweep({ body, stages }, signal),
    staleTime: 0, gcTime: 0, retry: false, enabled: !secret && stages.length > 0, placeholderData: keepPreviousData,
  });
  const active = useActiveRun(true);
  const going = active.data && active.data.state !== "ended" ? active.data : null;
  const { start, pending } = useStartRun();
  // Told apart here too, so the number follows a click at once.
  const own = stages.reduce((n, s) => n + s.values.length, 0) + (proposed.data?.baseline_made ? 0 : 1);
  const images = own + (stages.some(s => ON.includes(s.setting)) ? CLOSER : 0);
  const seconds = plan.data?.seconds != null && plan.data.images ? plan.data.seconds / plan.data.images * images : null;
  const max = limit ?? limitFor(seconds);
  const failed = proposed.error ?? plan.error;
  const refused = secret ? "Not from a private turn or recipe" : proposed.data?.refused;
  const why = blocked ?? (secret ? refused : going ? "One run at a time" : refused
    ?? (failed ? failed.message : !proposed.data ? "Reading the workflow" : !stages.length ? "Choose a value to try" : null));
  const change = (s: Setting, fn: (e: Entry[]) => Entry[]) => setEdited(all => ({ ...all, [s]: fn(all[s] ?? entries(s)) }));
  const add = (s: Setting, value: SettingValue) => change(s, all => all.some(e => sameValue(e.value, value))
    ? all.map(e => sameValue(e.value, value) ? { ...e, on: true } : e)
    : [...all, { value, on: true }].sort((a, b) => typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : 0));
  async function go() {
    if (why || pending) return;
    setError("");
    try {
      const run = await start({ kind: "sweep", thread, private: secret, body, plan: { stages }, max_images: images, max_seconds: max });
      if (run) { close(); started(run); }
    } catch (e) {
      if (e instanceof RunActiveError) void active.refetch();
      else setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <Dialog open onClose={close} className="max-w-md" title={<span className="[overflow-wrap:anywhere]">Calibrate{checkpoint ? ` ${stemOf(checkpoint)}` : ""}</span>} labelledBy="calibrate-title" initialFocusRef={content}>
      <div ref={content} tabIndex={-1} className="text-xs outline-none focus-visible:shadow-none">
        {!proposed.data && !failed && !secret && <div aria-busy="true" aria-label="Reading the workflow" className="h-[10.25rem]" />}
        {rows.map(s => {
          const all = entries(s.setting);
          const on = all.filter(e => e.on).length;
          return (
            <PanelRow key={s.setting} name={SETTING[s.setting]}>
              {s.setting !== "checkpoint" && <span className="px-1 tabular-nums text-neutral-200">{valueText(s.start)} <span className="text-faint">now</span></span>}
              {all.map(e => <Chip key={JSON.stringify(e.value)} on={e.on} name={`${SETTING[s.setting]} ${valueText(e.value)}`} off={!e.on && on >= MAX_VALUES}
                toggle={() => change(s.setting, list => list.map(x => sameValue(x.value, e.value) ? { ...x, on: !x.on } : x))}>{valueText(e.value)}</Chip>)}
              {(s.setting === "cfg" || s.setting === "steps") && on < MAX_VALUES && <AddNumber setting={s.setting} add={v => { if (v !== s.start) add(s.setting, v); }} />}
              {s.setting === "checkpoint" && on < MAX_VALUES && (
                <Picker aria-label="Add a checkpoint" value="" searchable portal onChange={v => add("checkpoint", v)}
                  options={checkpoints.filter(c => c !== s.start && !all.some(e => e.on && e.value === c)).map(c => ({ value: c, label: stemOf(c) }))}
                  trigger={() => <AddMark />} />
              )}
            </PanelRow>
          );
        })}
        {!!proposed.data && <>
          <PanelRow name="Images" end={seconds != null && etaLabel(seconds)}><span className="tabular-nums text-neutral-100">Up to {images}</span></PanelRow>
          <PanelRow name="Time limit"><LimitPicker value={max} set={setLimit} side="up" /></PanelRow>
        </>}
        {going && <div className="border-t border-line/60 py-2"><ActiveRun run={going} where={where(going.thread)} onClick={close} /></div>}
        {(error || failed || refused) && <p role="alert" className="border-t border-line/60 py-2 text-red-300 [overflow-wrap:anywhere]">{error || failed?.message || refused}</p>}
        <div className="flex justify-end gap-2 pt-3">
          <Button size="sm" variant="ghost" className={touch ? "h-10" : ""} onClick={close}>Cancel</Button>
          <Tooltip content={why} side="up">
            <Button size="sm" variant="primary" aria-disabled={!!why || pending || undefined} aria-busy={pending || undefined}
              className={cn(touch && "h-10", (!!why || pending) && "opacity-50")} onClick={() => void go()}>{secret ? "Run" : `Run up to ${images} images`}</Button>
          </Tooltip>
        </div>
      </div>
    </Dialog>
  );
}

function AddMark() {
  const touch = useMediaQuery(TOUCH);
  return <span className={cn("grid place-items-center rounded-md border border-dashed border-line-strong text-muted hover:text-neutral-100", touch ? "size-10" : "size-6")}><Plus size={12} /></span>;
}

/** A value of the user's own: typed, kept with Enter or on leaving. */
function AddNumber({ setting, add }: { setting: "cfg" | "steps"; add: (n: number) => void }) {
  const [text, setText] = useState<string>();
  const touch = useMediaQuery(TOUCH);
  const [low, high] = RANGE[setting];
  const name = `Add a ${setting === "cfg" ? "CFG" : "steps"} value`;
  if (text == null) return <Tooltip bubble content={name}><button type="button" aria-label={name} onClick={() => setText("")}><AddMark /></button></Tooltip>;
  const n = Number(text.replace(",", "."));
  const valid = text.trim() !== "" && Number.isFinite(n) && n >= low && n <= high;
  const keep = () => {
    if (valid) add(setting === "steps" ? Math.round(n) : Math.round(n * 100) / 100);
    setText(undefined);
  };
  return (
    <Tooltip bubble content={text && !valid ? `${low} to ${high}` : undefined}>
      <input autoFocus inputMode="decimal" aria-label={name} aria-invalid={(!!text && !valid) || undefined} value={text} onChange={e => setText(e.target.value)} onBlur={keep}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); if (valid) { keep(); } }
          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setText(undefined); }
        }}
        className={cn("w-12 rounded-md border bg-canvas px-1.5 text-center tabular-nums text-neutral-100 outline-none", touch ? "h-10" : "h-6", text && !valid ? "border-red-700" : "border-brand-500/60")} />
    </Tooltip>
  );
}

const triedText = (f: Finding) => f.tried.map(t => valueText(t.value)).join(", ");

/** What was found for a checkpoint in this workflow, and the way to a
 * calibration; the first time, an offer that can be turned down. In a list
 * (`list`), it is closed before anything opens. */
export function CheckpointFindings({ checkpoint, workflow, list }: { checkpoint: string | null; workflow: string; list?: PickerList }) {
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
            <Tooltip content={`Among ${triedText(f)}`} className="min-w-0 flex-1">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="text-neutral-100">{SETTING[f.setting]} {valueText(f.pick.value)}</span>
                <span className="text-faint"> · one prompt, one seed{f.outdated && ", workflow edited since"}</span>
              </span>
            </Tooltip>
            <Button size="sm" className={cn("shrink-0 px-2", size)} aria-label={`Use ${SETTING[f.setting]} ${valueText(f.pick.value)}`}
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
