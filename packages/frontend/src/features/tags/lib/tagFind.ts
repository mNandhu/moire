/** Finding a tag among those on screen. Pure. */

const spaced = (s: string) => s.toLowerCase().replace(/[\\_-]+/g, " ").replace(/\s+/g, " ").trim();
const joined = (s: string) => s.replace(/ /g, "");

/** Whether what was typed finds a tag by one of its names: every word of it
 * somewhere in the name, in any order, or all of it with the spaces left out
 * (`highleg` finds `high_leg`). Not fuzzy: a tag lights up for what it says.
 * Nothing typed finds nothing. */
export function findsTag(typed: string, ...names: (string | null | undefined)[]): boolean {
  const q = spaced(typed);
  if (!q) return false;
  return names.some((name) => {
    if (!name) return false;
    const n = spaced(name);
    return q.split(" ").every((w) => n.includes(w)) || joined(n).includes(joined(q));
  });
}
