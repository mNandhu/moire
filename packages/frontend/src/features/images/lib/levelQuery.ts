// The filter panel's level buttons: the `level:` terms the query asks for at
// its top level, and the query with that set changed. Only a top-level
// `level:x`, or a group of nothing but `level:` terms under OR, counts as the
// buttons' own; a level written inside other brackets or under NOT is the
// viewer's and stays as it is. Pure.

import { isLevelName, type LevelTerm } from "@/features/tags/lib/sensitivity";
import { serializeQuery, term, tryParseQuery, type QueryNode } from "./query";

const levelOf = (n: QueryNode): LevelTerm | null =>
  n.type === "term" && n.kind === "level" && isLevelName(n.value) ? (n.value.toLowerCase() as LevelTerm) : null;

/** The levels `n` asks for, when it is the buttons' own: one level term, or
 * an OR of level terms alone. */
function levelsOf(n: QueryNode): LevelTerm[] | null {
  const one = levelOf(n);
  if (one) return [one];
  if (n.type !== "or") return null;
  const all = n.children.map(levelOf);
  return all.every((l) => l !== null) ? (all as LevelTerm[]) : null;
}

const topParts = (node: QueryNode | null): QueryNode[] => (!node ? [] : node.type === "and" ? node.children : [node]);

/** The levels the query's top level asks for (none when it asks for none, or
 * doesn't parse). Pure. */
export function queryLevels(q: string): LevelTerm[] {
  const parsed = tryParseQuery(q);
  if (parsed.error) return [];
  const own = topParts(parsed.node).map(levelsOf).find((l) => l !== null);
  return own ? [...new Set(own)] : [];
}

/** `q` asking for `levels` (any of them) instead of the levels it asked for
 * at its top level; none leaves level out. A query that doesn't parse is
 * left as it is. Pure. */
export function withLevels(q: string, levels: readonly LevelTerm[]): string {
  const parsed = tryParseQuery(q);
  if (parsed.error) return q;
  const rest = topParts(parsed.node).filter((n) => levelsOf(n) === null);
  const terms = [...new Set(levels)].map((l) => term("level", l));
  const group: QueryNode[] = terms.length === 0 ? [] : terms.length === 1 ? terms : [{ type: "or", children: terms }];
  const parts = [...rest, ...group];
  if (!parts.length) return "";
  return serializeQuery(parts.length === 1 ? parts[0] : { type: "and", children: parts });
}
