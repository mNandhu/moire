import { BRIEF_LISTS, type Branch } from "./brief";

/** What the user has said so far in a conversation's briefs that could be a
 * lasting taste, as a set of ids: more than before means they just said
 * something. Open concerns aren't settled, and a verdict without a reason
 * says nothing of taste. Pure. */
export function saidIds(branches: readonly Pick<Branch, "id" | "brief">[]): Set<string> {
  return new Set(branches.flatMap(({ brief: b }) => [
    ...(b.feel ? [`f${b.feel.id}`] : []),
    ...BRIEF_LISTS.filter(l => l !== "concerns").flatMap(l => b[l].map(i => `i${i.id}`)),
    ...b.verdicts.filter(v => !v.private && (v.note || ("said" in v && v.said))).map(v => `v${v.id}:${v.note ?? ""}`),
  ]));
}
