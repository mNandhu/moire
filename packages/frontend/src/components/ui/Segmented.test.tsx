import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Segmented } from "./Segmented";

const OPTIONS = [{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }] as const;

function Host({ start = "a" as "a" | "b" | "c" | "none", disabled = false }) {
  const [value, set] = useState<string>(start);
  return <Segmented<string> label="Pick" value={value} onChange={set} options={OPTIONS} disabled={disabled} />;
}
const radio = (name: string) => screen.getByRole("radio", { name });

it("goes round with the arrows, picking as it goes, and keeps them to itself", () => {
  const heard = vi.fn();
  window.addEventListener("keydown", heard);
  render(<Host />);
  radio("A").focus();
  fireEvent.keyDown(radio("A"), { key: "ArrowLeft" });
  expect(radio("C")).toBeChecked();
  expect(radio("C")).toHaveFocus();
  fireEvent.keyDown(radio("C"), { key: "ArrowDown" });
  expect(radio("A")).toBeChecked();
  expect(heard).not.toHaveBeenCalled();
  // The browser's own (Alt+Left goes back).
  fireEvent.keyDown(radio("A"), { key: "ArrowLeft", altKey: true });
  expect(radio("A")).toBeChecked();
  expect(heard).toHaveBeenCalledTimes(1);
  window.removeEventListener("keydown", heard);
});

it("has one tab stop: the picked one, or the first with none picked", () => {
  const { unmount } = render(<Host start="b" />);
  expect([radio("A"), radio("B"), radio("C")].map(r => r.tabIndex)).toEqual([-1, 0, -1]);
  unmount();
  render(<Host start="none" />);
  expect([radio("A"), radio("B"), radio("C")].map(r => r.tabIndex)).toEqual([0, -1, -1]);
});
