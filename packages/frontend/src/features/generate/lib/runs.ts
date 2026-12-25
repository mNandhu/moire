/** Runs: experiments and calibrations the server makes by itself
 * (docs/dev/llm-memory.md, "M5 runs"). The browser starts one, shows it and
 * answers it; everything here is as the server says. */

import { api, apiJson, httpError, isNotFound, jsonInit } from "@/lib/api";
import type { QueueBody } from "./generate";
import { ACTIVE_RUN_KEY, RUNS_KEY, RUN_VIEWS_KEY } from "./generateKeys";
export { ACTIVE_RUN_KEY, RUNS_KEY } from "./generateKeys";
import type { BriefItem } from "./brief";
import type { GenerateForm } from "./generateForm";
import { restore } from "../components/conversationState";
import { promptTerms } from "./prompt/promptOutline";
import type { Attachment } from "./pictures";
import { randomKey, validKey } from "./trials";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

const BASE = "/api/v1/generate/runs";

type RunKind = "sweep" | "experiment";
export type RunMode = "supervised" | "auto";
type RunState = "running" | "waiting" | "paused" | "stopping" | "ended";
type RunReason =
  | "approve" | "pick" | "unsure" | "no_vision" | "no_sharing"
  | "user" | "restart" | "failures" | "stalled" | "provider" | "comfyui" | "outside"
  | "finished" | "budget" | "time" | "stopped" | "error";
export type RunVerdict = "closer" | "same" | "worse";
export type RunChange = { field: string; before: string | number | null; after: string | number | null; text: string };
export type Setting = "cfg" | "steps" | "sampler" | "checkpoint";
type SamplerPair = { sampler: string | null; scheduler: string | null };
export type SettingValue = number | string | SamplerPair | null;

/** One of a run's traits in one image, and what is there. */
type TraitCheck = { match: "yes" | "partly" | "no"; shows: string };

export type RunStep = {
  n: number;
  state: "proposed" | "approved" | "skipped" | "queued" | "made" | "done" | "hidden" | "missing" | "failed" | "cancelled";
  parent: number | null;
  baseline: boolean;
  /** From the baseline, and from the step it builds on. */
  changes: RunChange[];
  change: RunChange[];
  data: { stage?: number; setting?: Setting; value?: SettingValue; label?: string; lever?: string; against?: number };
  images: number;
  batch_id: number | null;
  image_id: string | null;
  thumb_url: string | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  /** The seconds hold a checkpoint's loading. */
  loading: boolean;
  error: string | null;
  progress: { value: number | null; max: number | null; node: string | null } | null;
  elapsed: number | null;
  created_at: number;
  settled_at: number | null;
  reading: { by: "model" | "user"; verdict: RunVerdict | "unsure"; remark: string } | null;
  /** The run's `traits` in this image, in their order; empty when nobody looked. */
  checks: TraitCheck[];
};

export type RunStage = {
  setting: Setting; start: SettingValue; values: SettingValue[];
  base: number | null; pick: number | null; closer: boolean; of: number | null; begun: boolean;
};

export type Run = {
  id: string;
  kind: RunKind;
  mode: RunMode | null;
  thread: string | null;
  state: RunState;
  reason: RunReason | null;
  detail: string;
  goal: string;
  generator: { _id: string; name: string | null };
  checkpoint: string | null;
  seed: number;
  image_id: string | null;
  /** What an experiment is to match, and what makes a match. */
  /** `gone`: one of the library that isn't shown any more. */
  references: (Attachment & { gone?: boolean })[];
  traits: string[];
  allowed: string[];
  locks: string[];
  images: { used: number; cap: number };
  seconds: { used: number; cap: number };
  steps: RunStep[];
  stages: RunStage[];
  pick: { stage: number; steps: { n: number; value: SettingValue }[]; next: Setting | null; closer: Partial<Record<string, number[]>> } | null;
  held: { n: number; change: RunChange[]; positive: string | null; negative: string | null; before_positive: string | null; before_negative: string | null } | null;
  unstopped: { n: number; batch_id: number } | null;
  best: number | null;
  asking: { step: number; against: number } | null;
  summary: { baseline: number; candidate: number | null; changes: RunChange[]; images: number; seconds: number; unsure: number } | null;
  created_at: number;
  ended_at: number | null;
};

export type SweepPlan = {
  settings: { setting: Setting; start: SettingValue; values: SettingValue[]; why: string | null }[];
  stages: { setting: Setting; start: SettingValue; values: SettingValue[] }[];
  baseline_made: boolean;
  images: number;
  seconds: number | null;
  refused: string | null;
  active: string | null;
};
export type ExperimentPlan = { kind: "experiment"; available: boolean; why: string; seconds_per_image: number | null; vision: "ok" | "no_vision" | "no_sharing" };

export type Finding = {
  id: string; run_id: string; setting: Setting;
  tried: { value: SettingValue; image_id: string | null; seconds: number | null; loading: boolean }[];
  pick: { value: SettingValue; kept: boolean };
  conditions: { prompt: string | null; negative: string | null; seed: number; width: number | null; height: number | null; sampling: Record<string, unknown> };
  outdated: boolean;
  created_at: number;
};
export type Findings = { checkpoint: string | null; workflow: string; findings: Finding[]; dismissed: boolean; offer: boolean };

export type StartBody = {
  id: string; kind: RunKind; thread: string | null; private: boolean; body: QueueBody; image?: string;
  plan?: { stages: { setting: Setting; values: SettingValue[] }[] } | { checkpoints: string[] };
  /** Images to match: the user's own as pixels, a library one's id. */
  references?: Attachment[];
  goal?: string; lock_negative?: boolean; keep?: string[]; mode?: RunMode; allowed?: string[]; locks?: string[];
  max_images: number; max_seconds: number;
};

// --- What a thread keeps ------------------------------------------------------

/** A run in a conversation's log: its id, and the turn it was started after
 * (none: before any). The server has the rest. */
export type RunRef = { id: string; after?: number; at: number; dismissed?: boolean };

/** A thread's saved runs, as far as they read; undefined for none. Pure. */
export function readRuns(x: unknown): RunRef[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const seen = new Set<string>();
  const out = x.flatMap((r): RunRef[] => {
    if (!r || typeof r !== "object" || !validKey(r.id) || seen.has(r.id)) return [];
    seen.add(r.id);
    return [{ id: r.id, ...(typeof r.after === "number" ? { after: r.after } : {}), at: Number(r.at) || 0, ...(r.dismissed === true ? { dismissed: true } : {}) }];
  });
  return out.length ? out.sort((a, b) => a.at - b.at) : undefined;
}

/** Where in `turns` a run is drawn after: -1, before them all. Its turn
 * gone, the last one that was there before it (ids go up with time). Pure. */
export function runAt(ref: RunRef, turns: readonly { id?: number }[]): number {
  if (ref.after == null) return -1;
  const at = turns.findIndex(t => t.id === ref.after);
  if (at >= 0) return at;
  return turns.reduce((last, t, i) => t.id != null && t.id < ref.after! ? i : last, -1);
}

// --- Reading one ----------------------------------------------------------------

export const runKey = (id: string) => [...RUN_VIEWS_KEY, id] as const;
const threadRunsKey = (thread: string) => [...RUNS_KEY, "thread", thread] as const;
export const findingsKey = (workflow: string, checkpoint: string | null) => [...RUNS_KEY, "findings", workflow, checkpoint ?? ""] as const;

const PENDING = new Set<RunStep["state"]>(["approved", "queued", "made"]);
/** The step being made now, if any. */
export const pendingStep = (run: Pick<Run, "steps">) => run.steps.find(s => PENDING.has(s.state));

/** How often a run is read again: at once while it works, slowly while it
 * waits (another tab may answer), never once it has ended and its images are
 * in. Pure. */
export function runInterval(run: Run | undefined): number | false {
  if (!run) return false;
  if (run.state === "running" || run.state === "stopping") return 1000;
  if (run.steps.some(s => s.state === "made")) return 2000;
  return run.state === "ended" ? false : 4000;
}

const runQuery = (id: string) => ({
  queryKey: runKey(id),
  queryFn: ({ signal }: { signal: AbortSignal }) => api<Run>(`${BASE}/${id}`, { signal }),
  refetchInterval: (q: { state: { data?: Run; error: unknown } }) => isNotFound(q.state.error) ? false : runInterval(q.state.data),
  retry: (failures: number, e: unknown) => !isNotFound(e) && failures < 3,
});

/** Several runs, live, in order. */
export function useRuns(ids: string[]) {
  return useQueries({ queries: ids.map(runQuery) });
}

/** The run that hasn't ended, wherever it was started; null for none. */
export function useActiveRun(enabled: boolean, poll = true) {
  return useQuery({
    queryKey: ACTIVE_RUN_KEY,
    queryFn: ({ signal }) => api<Run | null>(`${BASE}/active`, { signal }),
    enabled, refetchInterval: poll ? 4000 : false, staleTime: 0,
  });
}

export function useThreadRuns(thread: string | undefined, visible: boolean) {
  return useQuery({
    queryKey: threadRunsKey(thread ?? ""),
    queryFn: ({ signal }) => api<Run[]>(`${BASE}?thread=${encodeURIComponent(thread!)}`, { signal }),
    enabled: visible && !!thread,
  });
}

export const planExperiment = (body: QueueBody, image: string | undefined, lock_negative: boolean | undefined, signal?: AbortSignal) =>
  apiJson<ExperimentPlan>(`${BASE}/plan`, "POST", { kind: "experiment", body, image, lock_negative }, { signal });
export const planSweep = (o: { body: QueueBody; image?: string; checkpoints?: string[]; stages?: { setting: Setting; values: SettingValue[] }[] }, signal?: AbortSignal) =>
  apiJson<SweepPlan>(`${BASE}/plan`, "POST", o, { signal });

export const useFindings = (workflow: string, checkpoint: string | null, enabled: boolean) => useQuery({
  queryKey: findingsKey(workflow, checkpoint),
  queryFn: ({ signal }) => api<Findings>(`${BASE}/findings?workflow=${encodeURIComponent(workflow)}${checkpoint ? `&checkpoint=${encodeURIComponent(checkpoint)}` : ""}`, { signal }),
  enabled, staleTime: 30_000,
});
export const dismissOffer = (workflow: string, checkpoint: string | null) =>
  apiJson<Findings>(`${BASE}/findings/dismiss`, "POST", { workflow, checkpoint });
export const deleteFinding = (id: string) => apiJson<{ findings: number }>(`${BASE}/findings/${encodeURIComponent(id)}`, "DELETE");

/** Another run is going: `active`, which. */
export class RunActiveError extends Error {
  constructor(message: string, public active: string) { super(message); }
}

async function postStart(body: StartBody): Promise<Run> {
  const r = await fetch(BASE, jsonInit("POST", body));
  if (r.status === 409) {
    const said = await r.clone().json().catch(() => null) as { detail?: string; active?: string } | null;
    if (said?.active) throw new RunActiveError(said.detail || "Another run is going", said.active);
  }
  if (!r.ok) throw await httpError(r);
  return r.json();
}

/** Start, under an id made once per intended run: a double click, or another
 * try after a failure, is the same one. A new one after it began. */
export function useStartRun() {
  const qc = useQueryClient();
  const id = useRef<string>(undefined);
  const going = useRef(false);
  const [pending, setPending] = useState(false);
  const start = useCallback(async (body: Omit<StartBody, "id">): Promise<Run | null> => {
    if (going.current) return null;
    going.current = true;
    setPending(true);
    id.current ??= randomKey();
    try {
      const run = await postStart({ id: id.current, ...body });
      id.current = undefined;
      qc.setQueryData(runKey(run.id), run);
      if (body.thread) void qc.invalidateQueries({ queryKey: threadRunsKey(body.thread) });
      return run;
    } finally {
      going.current = false;
      setPending(false);
      void qc.invalidateQueries({ queryKey: ACTIVE_RUN_KEY });
    }
  }, [qc]);
  return { start, pending };
}

export type RunActions = ReturnType<typeof useRunActions>;
/** What the user can say to run `id`. Each answers the whole run, which
 * stands over any read still on its way. One at a time. */
export function useRunActions(id: string) {
  const qc = useQueryClient();
  const going = useRef(false);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState("");
  const act = useCallback(async (path: string, body?: unknown) => {
    if (going.current) return false;
    going.current = true;
    setPending(path);
    setError("");
    try {
      await qc.cancelQueries({ queryKey: runKey(id) });
      const run = await apiJson<Run>(`${BASE}/${id}/${path}`, "POST", body);
      await qc.cancelQueries({ queryKey: runKey(id) });
      qc.setQueryData(runKey(id), run);
      void qc.invalidateQueries({ queryKey: ACTIVE_RUN_KEY });
      if (path === "pick") void qc.invalidateQueries({ queryKey: [...RUNS_KEY, "findings"] });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      void qc.invalidateQueries({ queryKey: runKey(id) });
      return false;
    } finally {
      going.current = false;
      setPending(undefined);
    }
  }, [qc, id]);
  return {
    busy: pending !== undefined, pending, error,
    pause: () => act("pause"), resume: () => act("resume"), stop: () => act("stop"),
    mode: (mode: RunMode) => act("mode", { mode }),
    approve: (n: number) => act(`steps/${n}/approve`), skip: (n: number) => act(`steps/${n}/skip`),
    verdict: (step: number, verdict: RunVerdict) => act("verdict", { step, verdict }),
    best: (step: number) => act("best", { step }),
    traits: (traits: string[], was: string[]) => act("traits", { traits, was }),
    pick: (stage: number, step: number | null, then: "next" | "closer" | "finish") => act("pick", { stage, step, then }),
  };
}

// --- Words ----------------------------------------------------------------------

export const SETTING: Record<Setting, string> = { cfg: "CFG", steps: "Steps", sampler: "Sampler", checkpoint: "Checkpoint" };
/** Mid-sentence: "Next: steps". */
export const settingWord = (s: Setting) => s === "cfg" ? "CFG" : s;

/** Why a run isn't going on, in one short line, and whether that needs the
 * user; null when nothing has to be said. Pure. */
export function runLine(run: Pick<Run, "kind" | "state" | "reason" | "detail">): { text: string; needs: boolean } | null {
  const { state, reason } = run;
  const detail = run.detail.trim().replace(/\.$/, "");
  const because = (text: string) => detail ? `${text}: ${detail}` : text;
  if (state === "stopping") return { text: "Stopping", needs: false };
  if (state === "waiting") {
    switch (reason) {
      case "unsure": return { text: because("Couldn't tell which is closer"), needs: true };
      case "no_vision": return { text: "This model can't see images, so you say", needs: true };
      case "no_sharing": return { text: "This model isn't allowed your images, so you say", needs: true };
      default: return null;
    }
  }
  if (state === "paused") {
    switch (reason) {
      case "user": return { text: "Paused", needs: false };
      case "restart": return { text: "Paused when Moiré restarted", needs: true };
      case "failures": return { text: because("Paused after two failed images"), needs: true };
      case "stalled": return { text: detail ? `Paused. ${detail}.` : "Paused, the last two changes didn't help", needs: true };
      case "provider": return { text: because("Paused, the model or its permissions changed"), needs: true };
      case "comfyui": return { text: detail ? `Paused. ${detail}.` : "Paused, ComfyUI can't be reached", needs: true };
      case "outside": return { text: because("Paused, the next change isn't allowed"), needs: true };
      default: return { text: "Paused", needs: true };
    }
  }
  if (state === "ended") {
    switch (reason) {
      case "budget": return { text: "Ended, the image limit is up", needs: false };
      case "time": return { text: "Ended, the time limit is up", needs: false };
      case "stopped": return { text: "Stopped", needs: false };
      case "error": return { text: because("Ended by an error"), needs: false };
      default: return { text: because("Finished"), needs: false };
    }
  }
  return null;
}

/** A diff's term without its weight, and that weight: `fog:1.2`. */
function term(x: string): { name: string; weight: number } {
  const m = /^(.*):(-?\d+(?:\.\d+)?)$/.exec(x);
  return m ? { name: m[1], weight: Number(m[2]) } : { name: x, weight: 1 };
}
const said = (x: string) => {
  const { name, weight } = term(x);
  return name.replace(/_/g, " ") + (weight === 1 ? "" : ` ${weight}`);
};

/** One change as a tile's caption says it: "+heavy fog", "fog 1 → 1.2",
 * "mist → fog"; the negative's named. Settings as the server words them. Pure. */
export function stepChange(c: RunChange): string {
  if (c.field !== "prompt" && c.field !== "negative") return c.text;
  const head = c.field === "negative" ? "Negative " : "";
  const before = String(c.before ?? ""), after = String(c.after ?? "");
  if (!before) return `${head}+${said(after)}`;
  if (!after) return `${head}\u2212${said(before)}`;
  const a = term(before), b = term(after);
  return a.name === b.name ? `${head}${a.name.replace(/_/g, " ")} ${a.weight} → ${b.weight}` : `${head}${said(before)} → ${said(after)}`;
}

/** What a step tried: "Start", its changes, or a name for what isn't a
 * change of the recipe ("New seed"). Pure. */
export const stepText = (s: Pick<RunStep, "baseline" | "change" | "data">) =>
  s.baseline ? "Start" : s.data.lever === "draft" ? s.data.label || "" : s.change.map(stepChange).join(", ") || s.data.label || "";

export const sameValue = (a: SettingValue | undefined, b: SettingValue | undefined) =>
  typeof a === "object" && a && typeof b === "object" && b ? a.sampler === b.sampler && a.scheduler === b.scheduler : a === b;
/** A setting's value in words: "7", "euler a karras", a checkpoint's name. Pure. */
export function valueText(v: SettingValue | undefined): string {
  if (v == null) return "";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v.split(/[\\/]/).pop()!.replace(/\.(safetensors|ckpt|sft|gguf|pt)$/i, "");
  const sampler = (v.sampler ?? "").replace(/_ancestral$/, " a").replace(/_/g, " ");
  return v.scheduler && v.scheduler !== "normal" ? `${sampler} ${v.scheduler.replace(/_/g, " ")}` : sampler;
}

// --- The card's tiles --------------------------------------------------------------

export type Shape = "portrait" | "square" | "landscape";
/** The images' own shape, from the first step (they all have it), before
 * any has loaded: every box is sized by it. Pure. */
export function runShape(run: Pick<Run, "steps">): { ratio: number; shape: Shape } {
  const s = run.steps.find(x => x.width && x.height);
  const ratio = s ? s.width! / s.height! : 1;
  return { ratio, shape: ratio > 1.1 ? "landscape" : ratio < 0.9 ? "portrait" : "square" };
}

/** How long a step took; null when that isn't known. Pure. */
export const secondsText = (s: RunStep) => s.seconds == null ? null : `${s.seconds < 10 ? Math.round(s.seconds * 10) / 10 : Math.round(s.seconds)} s`;

/** Whether a step's image can be looked at. */
export const viewable = (s: RunStep | undefined): s is RunStep & { image_id: string } => !!s?.image_id && s.state === "done";

export type Tile = {
  key: string;
  /** "next": the model is choosing the next change; "planned": a value still to come. */
  kind: "step" | "held" | "asked" | "next" | "planned";
  step?: RunStep;
  caption: string;
  value?: SettingValue;
  /** The value in use before the calibration. */
  now?: boolean;
  /** The calibration stage it was made for. */
  stage?: number;
};

/** An experiment's tiles in the order made. Skipped steps have none. The next
 * one's place is there while it is chosen, and a change to approve takes it.
 * A verdict is asked in a row of its own under them: the image it is about
 * stays where it was made. Pure. */
export function experimentTiles(run: Run): Tile[] {
  const out = run.steps.flatMap((step): Tile[] => {
    if (step.state === "skipped" || step.state === "proposed") return [];
    const caption = stepText(step);
    return [{ key: `s${step.n}`, kind: "step", step, caption }];
  });
  if (run.asking) out.push({ key: "asked", kind: "asked", caption: "" });
  if (run.held) return [...out, { key: `s${run.held.n}`, kind: "held", caption: run.held.change.map(stepChange).join(", ") }];
  const next = run.steps.reduce((n, s) => Math.max(n, s.n), -1) + 1;
  if (run.state === "running" && !pendingStep(run) && run.images.used < run.images.cap) {
    out.push({ key: `s${next}`, kind: "next", caption: "" });
  }
  return out;
}

export type Section = { setting: Setting; /** Its stages' places in the run. */ stages: number[]; tiles: Tile[]; pick: number | null };

/** A calibration's tiles, a row of values per setting. All a setting's values
 * have their place from the start, in order of size, so nothing moves as the
 * images come; once ended only those tried. Pure. */
export function sweepSections(run: Run): Section[] {
  const begun = run.stages.map((stage, index) => ({ stage, index })).filter(x => x.stage.begun);
  const live = run.state !== "ended" && run.state !== "stopping";
  return begun.filter(x => !x.stage.closer).map(({ stage: root, index }) => {
    const own = begun.filter(x => x.index === index || (x.stage.closer && x.stage.of === index));
    const first = run.steps.find(s => root.base == null ? s.baseline : s.n === root.base);
    const setting = root.setting;
    const every: Tile[] = [
      { key: `${index}:start`, kind: first ? "step" : "planned", step: first, value: root.start, now: true, stage: index, caption: valueText(root.start) },
      ...own.flatMap(({ stage, index: at }) => stage.values.map((value): Tile => {
        // Made again after a failure: the last one stands.
        const step = run.steps.filter(s => s.data.stage === at && sameValue(s.data.value, value)).pop();
        return { key: `${index}:${JSON.stringify(value)}`, kind: step ? "step" : "planned", step, value, stage: at, caption: valueText(value) };
      })),
    ];
    const tiles = every.filter(t => t.kind !== "planned" || live);
    if (setting === "cfg" || setting === "steps") tiles.sort((a, b) => Number(a.value) - Number(b.value));
    return { setting, stages: own.map(x => x.index), tiles, pick: own.reduce<number | null>((p, x) => x.stage.pick ?? p, null) };
  });
}

/** The setting a calibration is on: the one asked about, else the last begun
 * while it goes on. None once that is picked. Pure. */
export function openSection(run: Run): Section | undefined {
  const all = sweepSections(run);
  if (run.pick) return all.find(s => s.stages.includes(run.pick!.stage));
  const last = all[all.length - 1];
  return run.state !== "ended" && run.state !== "stopping" && last?.pick == null ? last : undefined;
}

/** A setting's tiles with their values hidden: in an order of their own (the
 * same for the same `salt`), lettered. A closer look's come after, so those
 * there keep their letters. Pure. */
export function hiddenTiles(tiles: Tile[], salt: string): Tile[] {
  const hash = (text: string) => {
    let h = 2166136261;
    for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    // The last characters alone would keep neighbours together.
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    return (h ^ (h >>> 13)) >>> 0;
  };
  return tiles.map(t => ({ t, h: hash(`${salt} ${t.key}`) }))
    .sort((a, b) => (a.t.stage ?? 0) - (b.t.stage ?? 0) || a.h - b.h)
    .map(({ t }, i) => ({ ...t, caption: String.fromCharCode(65 + i), now: undefined }));
}

/** The widest `count` boxes of one `ratio` (with `under` px below each) can
 * be with all of them in a `width` by `height` space; under `least`, as many
 * a row as are that wide, and the rest scrolls. Pure. */
export function fitTiles(count: number, ratio: number, width: number, height: number, { gap, under, least }: { gap: number; under: number; least: number }): { columns: number; size: number } {
  let best = { columns: 1, size: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.ceil(count / columns);
    const size = Math.floor(Math.min((width - gap * (columns - 1)) / columns, ((height - gap * (rows - 1)) / rows - under) * ratio));
    if (size > best.size) best = { columns, size };
  }
  if (best.size >= least) return best;
  const columns = Math.max(1, Math.min(count, Math.floor((width + gap) / (least + gap))));
  return { columns, size: Math.floor((width - gap * (columns - 1)) / columns) };
}

/** What a calibration that ended picked, by setting. Pure. */
export function picked(run: Run): { setting: Setting; value: SettingValue }[] {
  return sweepSections(run).flatMap(s => {
    const tile = s.pick == null ? undefined : s.tiles.find(t => t.step?.n === s.pick);
    return tile?.value != null ? [{ setting: s.setting, value: tile.value }] : [];
  });
}

/** The image ids of a run's steps in the order made: what the conversation
 * numbers. */
export const runOutputs = (run: Run) => run.steps.flatMap(s => s.image_id && s.state !== "queued" ? [s.image_id] : []);

export type Marked = { text: string; mark?: "added" | "removed" };
/** The prompt a held step would send, with what it changes marked: what
 * comes in where it stands, what goes out struck through, in its old place
 * when `before` (the prompt it builds on) is known. Pure. */
export function markedPrompt(text: string, change: RunChange[], field: string, before?: string | null): Marked[] {
  const own = change.filter(c => c.field === field);
  const key = (x: string | number) => term(String(x)).name.toLowerCase().replace(/[\s_]+/g, " ").trim();
  const added = new Set(own.flatMap(c => c.after ? [key(c.after)] : []));
  const gone = own.flatMap(c => c.before && !(c.after && key(c.after) === key(c.before)) ? [key(c.before)] : []);
  const out: Marked[] = [];
  let at = 0;
  const old = before ? promptTerms(before) : [];
  /** What was dropped right before the term `name`, or at the very end. */
  const left = new Set(gone);
  const drop = (name: string | null) => {
    for (const g of [...left]) {
      const i = old.findIndex(t => key(t.name) === g);
      const next = i < 0 ? undefined : old.slice(i + 1).find(t => t.kind !== "noise" && !gone.includes(key(t.name)));
      if (name === null || (next && key(next.name) === name)) {
        left.delete(g);
        out.push({ text: g, mark: "removed" });
      }
    }
  };
  for (const t of promptTerms(text)) {
    const name = key(t.name);
    if (t.start < at) continue;
    if (t.start > at) out.push({ text: text.slice(at, t.start) });
    drop(name);
    out.push({ text: text.slice(t.start, t.end), ...(added.has(name) ? { mark: "added" as const } : {}) });
    at = t.end;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  drop(null);
  return out.filter(m => m.text);
}

// --- Starting one ---------------------------------------------------------------------

export const TIME_LIMITS = [5, 10, 20, 30, 60, 120, 240].map(min => min * 60);
export const limitText = (seconds: number) => seconds < 3600 ? `${seconds / 60} min` : `${seconds / 3600} h`;
/** A limit with room to spare over `estimate` seconds. Pure. */
export const limitFor = (estimate: number | null) =>
  estimate == null ? 30 * 60 : TIME_LIMITS.find(s => s >= Math.max(600, estimate * 2)) ?? TIME_LIMITS[TIME_LIMITS.length - 1];
/** The most images the panels offer (the server takes 100). */
export const RUN_IMAGES_MAX = 50;

/** The tag and section locks the run engine understands. */
export function runLocks(locks: readonly string[]): string[] {
  return locks.filter(k => k.startsWith("tag:") || k === "Prompt" || k === "Negative");
}

/** The brief's keep list as a run takes it. */
export const keepTexts = (keep: readonly BriefItem[]) => keep.map(k => k.text.trim()).filter(Boolean);

/** Where a run is shown: its conversation, or Generate's other mode. */
export const runHref = (id: string, thread: string | null | undefined) =>
  thread ? `/generate?mode=conversation&thread=${encodeURIComponent(thread)}&run=${encodeURIComponent(id)}` : `/generate?run=${encodeURIComponent(id)}`;

/** Whether the draft still is what an image was made with: what it draws,
 * not how many, its name or its seed (a run settles that itself). Pure. */
export function sameRecipe(a: GenerateForm, b: GenerateForm): boolean {
  const core = (f: GenerateForm) => JSON.stringify({ ...restore(f), name: null, count: 0, perRequest: null, seed: null, remix: null, fresh: [] });
  return core(a) === core(b);
}

/** The draft with what a calibration picked, on the checkpoint it ran on
 * (null: the workflow's own, which stays). Pure. */
export function withPicked(form: GenerateForm, values: readonly { setting: Setting; value: SettingValue }[], checkpoint: string | null): GenerateForm {
  const sampling = { ...form.sampling };
  let file = checkpoint;
  for (const { setting, value } of values) {
    if (setting === "checkpoint") file = typeof value === "string" ? value : file;
    else if (setting === "sampler" && value && typeof value === "object") {
      if (value.sampler) sampling.sampler = value.sampler;
      if (value.scheduler) sampling.scheduler = value.scheduler;
    } else if ((setting === "cfg" || setting === "steps") && typeof value === "number") sampling[setting] = value;
  }
  return { ...form, sampling, ...(file ? { checkpoint: file } : {}) };
}
