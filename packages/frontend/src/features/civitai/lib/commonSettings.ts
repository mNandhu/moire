import type { CivitaiImage } from "./civitai";

/** From fewer images than this, what they share says little. */
const ENOUGH = 5;

const said = <T,>(values: (T | null)[]): T[] | null => {
  const known = values.filter((v): v is T => v != null);
  return known.length < ENOUGH ? null : known;
};
const middle = (values: (number | null)[]): number | null => {
  const known = said(values)?.sort((a, b) => a - b);
  return known ? known[Math.floor((known.length - 1) / 2)] : null;
};
const most = (values: (string | null)[]): string | null => {
  const counts = new Map<string, number>();
  for (const v of said(values) ?? []) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/** What images are usually made with: the sampler most used, the middle one
 * of the steps and of the CFGs. Null for what too few of them say. */
export const commonSettings = (images: readonly Pick<CivitaiImage, "settings">[]) => ({
  sampler: most(images.map((i) => i.settings.sampler)),
  steps: middle(images.map((i) => i.settings.steps)),
  cfg: middle(images.map((i) => i.settings.cfg)),
});
