import { useState } from "react";
import { expect, it } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Verdict } from "../lib/brief";
import { VerdictControl } from "./ConversationOutput";

function Judged() {
  const [current, setCurrent] = useState<Verdict>();
  return <VerdictControl number={3} verdict={{ current, set: (verdict) => setCurrent({ verdict } as Verdict), clear: () => setCurrent(undefined) }} />;
}

it("keeps the keyboard's place when a verdict is given and cleared", async () => {
  render(<Judged />);
  const works = screen.getAllByRole("button")[0];
  act(() => works.focus());
  fireEvent.click(works);
  const menu = screen.getByRole("button", { name: "Your verdict on #3" });
  expect(menu).toHaveFocus();
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Clear verdict" }));
  await waitFor(() => expect(screen.getAllByRole("button")[0]).toHaveFocus());
  expect(screen.getByRole("group", { name: "Your verdict on #3" })).toBeInTheDocument();
});
