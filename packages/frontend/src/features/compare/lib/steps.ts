import type { StepItem, StepList } from "@/lib/stepList";

/** How many images each side of the one compared go along. */
const REACH = 60;

/** What the Compare view walks an image of `items` through: the ones around
 * it, since a whole feed is too much for a history entry. `name`: the list
 * they are published under, if any. */
export function stepsAround(items: readonly StepItem[], id: string, name = "compare"): StepList | undefined {
  const at = items.findIndex((x) => x._id === id);
  if (at < 0) return undefined;
  return {
    name,
    items: items.slice(Math.max(0, at - REACH), at + REACH + 1)
      .map(({ _id, width, height, thumb_url }) => ({ _id, width, height, thumb_url })),
  };
}
