import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { InlineRename } from "./InlineRename";

const open = (props: Partial<Parameters<typeof InlineRename>[0]> = {}) => {
  const onCommit = vi.fn();
  render(<InlineRename value="Old" label="batch" onCommit={onCommit} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Rename batch" }));
  const field = screen.getByRole("textbox", { name: "Batch name" });
  return { onCommit, field };
};

describe("InlineRename", () => {
  it("commits once on Enter, trimmed", () => {
    const { onCommit, field } = open();
    fireEvent.change(field, { target: { value: "  New  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("New");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the name with the tick that stands in for the pencil", () => {
    const { onCommit, field } = open();
    expect(screen.queryByRole("button", { name: "Rename batch" })).toBeNull();
    fireEvent.change(field, { target: { value: "New" } });
    const tick = screen.getByRole("button", { name: "Done renaming batch" });
    fireEvent.mouseDown(tick);
    fireEvent.click(tick);
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("New");
    expect(screen.getByRole("button", { name: "Rename batch" })).toBeTruthy();
  });

  it("opens with the caret after the name, nothing selected", () => {
    const { field } = open();
    const input = field as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([3, 3]);
  });

  it("commits on leaving the field", () => {
    const { onCommit, field } = open();
    fireEvent.change(field, { target: { value: "New" } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledWith("New");
  });

  it("drops the edit on Escape", () => {
    const { onCommit, field } = open();
    fireEvent.change(field, { target: { value: "New" } });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByText("Old")).toBeTruthy();
  });

  it("resets without committing", () => {
    const onReset = vi.fn();
    const { onCommit } = open({ reset: { label: "Use auto name", onReset } });
    const button = screen.getByRole("button", { name: "Use auto name" });
    fireEvent.mouseDown(button);
    fireEvent.click(button);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("tabbing to the reset button keeps the edit open", () => {
    const onReset = vi.fn();
    const { onCommit, field } = open({ reset: { label: "Use auto name", onReset } });
    const button = screen.getByRole("button", { name: "Use auto name" });
    fireEvent.blur(field, { relatedTarget: button });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Batch name" })).toBeTruthy();
    fireEvent.blur(button, { relatedTarget: null });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("commits again on a second edit", () => {
    const { onCommit, field } = open();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Rename batch" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Batch name" }), { key: "Enter" });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });
});
