import type { RemixFix } from "./generateForm";

const VERBS: Record<RemixFix["op"], string> = {
  add: "Add",
  remove: "Remove",
  weight_up: "More weight on",
  weight_down: "Less weight on",
};

/** A suggested fix as words: "More weight on red eyes, in the negative". */
export function fixText(f: { op: RemixFix["op"]; tag: string; where: string }): string {
  return `${VERBS[f.op] ?? f.op} ${f.tag.replace(/_/g, " ")}, in the ${f.where === "negative" ? "negative" : "prompt"}`;
}
