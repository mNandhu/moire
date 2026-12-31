/** Where the recipes of two or more images differ, as rows to read: each
 * setting by its values and the images that have each, the prompts by the
 * terms only some of them have. Images are named by their place. Pure. */

import type { Recipe, Term } from "./recipes";

/** A value and the images that have it; null, neither recorded nor known. */
export type Group = { value: string | null; on: number[] };
export type Row = {
  key: string;
  label: string;
  groups: Group[];
  /** The value names a model file, shown by its own name. */
  model?: "checkpoint";
  /** The label does. */
  lora?: string;
};
export type TermDiff = {
  /** On every image that records a prompt, at one weight. */
  shared: Term[];
  /** On some of them only, by which. */
  only: { on: number[]; terms: Term[] }[];
  /** At different weights; "none" where it is missing. */
  weights: { text: string; hidden: boolean; groups: Group[] }[];
  /** Images whose prompt isn't recorded: left out of all of the above. */
  unknown: number[];
};
export type RecipeTable = {
  changed: Row[];
  /** Every image has the one value. */
  same: Row[];
  /** One value too, but not every image says: neither alike nor different,
   * by the images that do. */
  partial: { on: number[]; rows: Row[] }[];
  prompt: TermDiff;
  negative: TermDiff;
};

/** A LoRA's strength on an image without it, a term's weight in a prompt
 * without it. */
export const NONE = "none";
/** The strength of a LoRA that was used at one its file doesn't say. */
export const UNSTATED = "unstated";

function groupBy(values: (string | null)[]): Group[] {
  const groups: Group[] = [];
  values.forEach((value, i) => {
    const same = groups.find((g) => g.value?.toLowerCase() === value?.toLowerCase());
    if (same) same.on.push(i);
    else groups.push({ value, on: [i] });
  });
  // What isn't recorded comes last: the values are what is read.
  return groups.sort((a, b) => Number(a.value === null) - Number(b.value === null));
}

const text = (v: string | number | null | undefined) => (v == null || v === "" ? null : String(v));

const SETTINGS: { key: string; label: string; model?: "checkpoint"; of: (r: Recipe) => string | null }[] = [
  { key: "checkpoint", label: "Checkpoint", model: "checkpoint", of: (r) => r.checkpoint },
  {
    key: "workflow",
    label: "Workflow",
    of: (r) => r.workflow && (r.workflow.name ?? (r.workflow.sig ? `Unnamed (${r.workflow.sig.slice(0, 4)})` : null)),
  },
  { key: "size", label: "Size", of: (r) => (r.width && r.height ? `${r.width} × ${r.height}` : null) },
  { key: "seed", label: "Seed", of: (r) => text(r.seed) },
  { key: "place", label: "In its request", of: (r) => (r.place == null ? null : `Image ${r.place}`) },
  { key: "sampler", label: "Sampler", of: (r) => text(r.sampler) },
  { key: "scheduler", label: "Scheduler", of: (r) => text(r.scheduler) },
  { key: "steps", label: "Steps", of: (r) => text(r.steps) },
  { key: "cfg", label: "CFG", of: (r) => text(r.cfg) },
  { key: "clip_skip", label: "Clip skip", of: (r) => text(r.clip_skip) },
];

function loraRows(recipes: readonly (Recipe | null)[]): Row[] {
  const names = new Map<string, string>();
  for (const r of recipes) for (const l of r?.loras ?? []) if (!names.has(l.name.toLowerCase())) names.set(l.name.toLowerCase(), l.name);
  return [...names].map(([key, name]) => ({
    key: `lora:${key}`,
    label: "LoRA",
    lora: name,
    groups: groupBy(strengths(recipes, key)),
  }));
}

/** A LoRA's strength on each image. One unstated differs from its not being
 * there, but says nothing against another strength: not recorded, then. */
function strengths(recipes: readonly (Recipe | null)[], key: string): (string | null)[] {
  const all = recipes.map((r) => {
    if (!r?.loras) return null;
    const at = r.loras.find((l) => l.name.toLowerCase() === key);
    return at ? String(at.strength ?? UNSTATED) : NONE;
  });
  const comparable = !all.includes(NONE) && all.some((v) => v !== null && v !== UNSTATED);
  return comparable ? all.map((v) => (v === UNSTATED ? null : v)) : all;
}

/** The terms of each image's prompt held against the others'. */
export function termDiff(prompts: readonly (Term[] | null | undefined)[]): TermDiff {
  const known = prompts.flatMap((p, i) => (p ? [i] : []));
  const out: TermDiff = { shared: [], only: [], weights: [], unknown: prompts.flatMap((p, i) => (p ? [] : [i])) };
  const maps = prompts.map((p) => new Map((p ?? []).map((t) => [t.text, t])));
  const seen = new Set<string>();
  const only = new Map<string, { on: number[]; terms: Term[] }>();
  for (const i of known) {
    for (const term of prompts[i]!) {
      if (seen.has(term.text)) continue;
      seen.add(term.text);
      const on = known.filter((k) => maps[k].has(term.text));
      if (on.some((k) => maps[k].get(term.text)!.weight !== term.weight)) {
        const groups = groupBy(prompts.map((_, k) => String(maps[k].get(term.text)?.weight ?? NONE)));
        out.weights.push({
          text: term.text,
          hidden: term.hidden,
          groups: groups.flatMap((g) => {
            const here = g.on.filter((k) => known.includes(k));
            return here.length ? [{ ...g, on: here }] : [];
          }),
        });
      } else if (on.length === known.length) out.shared.push(term);
      else {
        const key = on.join();
        if (!only.has(key)) only.set(key, { on, terms: [] });
        only.get(key)!.terms.push(term);
      }
    }
  }
  // The one prompt there is isn't shared with any other.
  if (known.length === 1 && prompts.length > 1 && out.shared.length) {
    only.set("", { on: known, terms: out.shared });
    out.shared = [];
  }
  // Each image's own terms first, then what several share.
  out.only = [...only.values()].sort((a, b) => a.on.length - b.on.length || a.on[0] - b.on[0]);
  return out;
}

/** `recipes`, null for an image that is gone, as one table. */
export function recipeTable(recipes: readonly (Recipe | null)[]): RecipeTable {
  const [model, ...rest] = SETTINGS.map(({ of, ...row }): Row => ({ ...row, groups: groupBy(recipes.map((r) => (r ? of(r) : null))) }));
  const rows = [model, ...loraRows(recipes), ...rest];
  const partial = new Map<string, { on: number[]; rows: Row[] }>();
  for (const row of rows) {
    const [said, unsaid] = row.groups;
    // A place in a request is nothing an image could be missing.
    if (row.groups.length !== 2 || said.value === null || unsaid.value !== null || row.key === "place") continue;
    const key = said.on.join();
    if (!partial.has(key)) partial.set(key, { on: said.on, rows: [] });
    partial.get(key)!.rows.push(row);
  }
  const values = (r: Row) => r.groups.filter((g) => g.value !== null).length;
  return {
    changed: rows.filter((r) => values(r) > 1),
    same: rows.filter((r) => values(r) === 1 && r.groups.length === 1),
    partial: [...partial.values()],
    prompt: termDiff(recipes.map((r) => r?.prompt)),
    negative: termDiff(recipes.map((r) => r?.negative)),
  };
}

export const differs = (d: TermDiff) => d.only.length > 0 || d.weights.length > 0;
