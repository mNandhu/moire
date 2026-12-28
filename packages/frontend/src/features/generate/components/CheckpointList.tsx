import { useState, type ReactNode } from "react";
import { Picker, type PickerList, type PickerOption } from "@/components/ui";
import { useNavigate } from "react-router-dom";
import { baseOf, fits } from "../lib/baseModels";
import { useModelProfiles } from "../lib/generate";
import { ckptKey, savedVersion } from "@/features/metadata/lib/modelNames";
import { drawsText, imagesText, meanText, type CheckpointRow } from "@/features/llm/lib/advice";
import { useAdvice } from "@/features/llm/lib/adviceApi";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { NewMark } from "./NewMark";
import { CheckpointName, MeanScore, TagStrip } from "./CheckpointMarks";
import { CheckpointFindings, useCalibration } from "./Calibration";
import { CheckpointProfile } from "./CheckpointProfile";

/** A row of the list; `folder`, for one of two files of the same name. Its
 * height is the same with nothing known of it yet, or at all, so nothing moves under the pointer. */
function Row({ name, folder, base, inUse, fresh, row, loading }: { name: string; folder?: string; base: string | null; inUse: boolean; fresh: boolean; row?: CheckpointRow; loading: boolean }) {
  return (
    <span className="flex h-9 min-w-0 flex-1 items-center gap-2 sm:gap-3">
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5 leading-5 sm:gap-2 text-neutral-100">
          <CheckpointName name={name} />
          {inUse && <span className="shrink-0 text-2xs text-faint">in use</span>}
          {fresh && <NewMark />}
        </span>
        {row ? (
          <span className="flex items-center gap-1 truncate text-2xs tabular-nums text-faint">
            {row.scores.mean != null && <><MeanScore scores={row.scores} /><span aria-hidden>·</span></>}
            <span className="truncate">{imagesText(row.images)}{base && ` · ${base}`}{folder && ` · ${folder}`}</span>
          </span>
        ) : loading ? <span className="flex h-3.5 items-center"><span className="h-1.5 w-20 rounded-full bg-white/[0.06]" /></span>
          : (base || folder) && <span className="block truncate text-2xs text-faint">{[base, folder].filter(Boolean).join(" · ")}</span>}
      </span>
      {!!row?.tags.length && <TagStrip tags={row.tags} />}
    </span>
  );
}

const rowText = (name: string, folder: string | undefined, base: string | null, inUse: boolean, fresh: boolean, row?: CheckpointRow) => [
  name, fresh && "New", base, folder, inUse && "in use",
  row && drawsText(row.tags), row?.scores.mean != null && `Score ${meanText(row.scores.mean)}`, row && imagesText(row.images),
].filter(Boolean).join(", ");

/** The checkpoints to choose from, each with how it did on the current
 * prompt, and the profile of the one pointed at beside the list. Asked for
 * when the list opens; a plain list until that is here, or without it. */
export function CheckpointList({ value, options: installed, onChange, prompt = "", workflow, bases, trigger, className, side, disabled }: {
  value: string | null;
  options: readonly string[];
  onChange: (v: string) => void;
  prompt?: string;
  /** Without one, a plain list: nothing is asked. */
  workflow?: string;
  /** The base models the workflow runs: checkpoints on others come last. */
  bases?: readonly string[];
  /** In place of the field-styled button, as wide as the picker. */
  trigger?: (open: boolean) => ReactNode;
  className?: string;
  side?: "up" | "down";
  disabled?: boolean;
}) {
  const [asked, setAsked] = useState<{ prompt: string; workflow: string } | null>(null);
  // One picked on CivitAI is among them before it is installed.
  const options = value && savedVersion(value) && !installed.includes(value) ? [value, ...installed] : installed;
  const { data, isPending } = useAdvice(asked);
  const calibrates = useCalibration()?.workflow === workflow;
  const rows = new Map(data?.checkpoints.map(c => [c.key, c]));
  const navigate = useNavigate();
  const nameOf = useModelName();
  const { data: profiles } = useModelProfiles();
  const runs = (n: string) => fits(bases, baseOf(n, profiles), profiles);
  const some = options.some(n => !runs(n));
  const news = new Set(profiles?.checkpoints?.filter(c => c.new).map(c => c.name));
  // What was just downloaded is what is looked for.
  const rank = (n: string) => 2 * Number(!runs(n)) + Number(!news.has(n));
  const listed = [...options].sort((a, b) => rank(a) - rank(b));
  const opts: PickerOption[] = listed.map(n => {
    const name = nameOf("checkpoint", n);
    const base = baseOf(n, profiles);
    const apart = some ? (runs(n) ? { group: "For this workflow" } : { group: "Other base models", dim: true }) : {};
    if (!workflow) return { value: n, label: name, keywords: n, hint: news.has(n) ? <NewMark /> : undefined, detail: n.includes("/") ? n : undefined, ...apart };
    const key = ckptKey(n);
    const folder = options.some(x => x !== n && ckptKey(x) === key) ? n.split(/[\\/]/).slice(0, -1).join("/") : undefined;
    const row = rows.get(key);
    const inUse = n === value;
    return { value: n, label: name, name: rowText(name, folder, base, inUse, news.has(n), row), keywords: `${n} ${base ?? ""}`, ...apart,
      content: <Row name={name} folder={folder} base={base} inUse={inUse} fresh={news.has(n)} row={row} loading={!!asked && isPending} /> };
  });
  return (
    <Picker aria-label="Checkpoint" value={value ?? ""} options={opts} onChange={onChange}
      placeholder={value ? nameOf("checkpoint", value) : "Choose a checkpoint"} searchable portal disabled={disabled} className={className} side={side}
      trigger={trigger && (({ open }) => trigger(open))} fill={!!trigger}
      {...(workflow ? {
        checks: false,
        footer: (
          <button type="button" onMouseDown={e => e.preventDefault()} onClick={() => navigate("/models")}
            className="w-full px-3 py-1.5 text-left text-sm text-muted hover:bg-white/[0.06] hover:text-neutral-100">
            Base models and defaults
          </button>
        ),
        onOpen: () => setAsked({ prompt, workflow }),
        onClose: () => setAsked(null),
        listClassName: { pop: "w-[min(24rem,calc(100vw-16px))]", list: "max-h-[min(22rem,60vh)]" },
        aside: (o: PickerOption, under: boolean, list: PickerList) => {
          const row = rows.get(ckptKey(o.value));
          const own = calibrates && <CheckpointFindings key={o.value} checkpoint={o.value} workflow={workflow} list={list} />;
          if (!row || (under && !row.tags.length && !row.scores.count && !row.trials.total)) {
            // Nothing known of it: it can be calibrated all the same.
            return own ? <div className="text-xs text-neutral-200">
              {!under && <p className="mb-2 text-sm font-medium leading-snug text-neutral-100 [overflow-wrap:anywhere]">{nameOf("checkpoint", o.value)}</p>}{own}
            </div> : null;
          }
          return <CheckpointProfile row={row} workflow={workflow} under={under}>{own}</CheckpointProfile>;
        },
      } : {})} />
  );
}

/** The profile of the checkpoint a workflow loads itself, for its cell's tip. */
export function FixedCheckpoint({ name, prompt, workflow, list }: { name: string | null; prompt: string; workflow: string; list?: PickerList }) {
  // As it was when the tip opened: not again for each key typed meanwhile.
  const [asked] = useState({ prompt, workflow });
  const { data } = useAdvice(asked);
  const row = name ? data?.checkpoints.find(c => c.key === ckptKey(name)) : undefined;
  return (
    // Short enough for above or below the cell; a long prompt's tags scroll.
    <div className="max-h-[45vh] w-[17rem] max-w-full overflow-y-auto overscroll-contain">
      <p className="text-muted">Set by this workflow</p>
      {row ? <div className="mt-2 border-t border-line pt-2"><CheckpointProfile row={row} workflow={workflow}>
        {list && <CheckpointFindings checkpoint={name} workflow={workflow} list={list} />}
      </CheckpointProfile></div> : list && <div className="mt-2"><CheckpointFindings checkpoint={name} workflow={workflow} list={list} /></div>}
    </div>
  );
}
