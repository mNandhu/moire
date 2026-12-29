import { Fragment } from "react";

/** A model file's name that wraps after its underscores, dashes and dots
 * before it is ever cut inside a word. */
export function BreakableName({ name }: { name: string }) {
  return (
    <span className="[overflow-wrap:anywhere]">
      {name.split(/(?<=[_\-.])/).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}
    </span>
  );
}
