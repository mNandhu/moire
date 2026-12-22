import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DropdownMenu, type DropdownItem } from "./DropdownMenu";

const item = (label: string, onClick = vi.fn()): DropdownItem => ({ label, onClick });
const trigger = () => screen.getByRole("button", { name: "Options" });
const focused = () => document.activeElement?.textContent;
const press = (key: string, more = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });

describe.each([false, true])("DropdownMenu's keys (portal: %s)", portal => {
  const page = vi.fn();
  afterEach(() => { window.removeEventListener("keydown", page); page.mockClear(); });

  it("opens on its first item, moves by arrows and gives the focus back", () => {
    render(<DropdownMenu portal={portal} aria-label="Options" icon="…" items={[item("Rename"), item("Copy"), item("Delete")]} />);
    window.addEventListener("keydown", page);
    fireEvent.click(trigger());
    expect(focused()).toBe("Rename");
    press("ArrowDown"); expect(focused()).toBe("Copy");
    press("ArrowUp"); press("ArrowUp"); expect(focused()).toBe("Delete");
    press("ArrowDown"); expect(focused()).toBe("Rename");
    press("End"); expect(focused()).toBe("Delete");
    press("Home"); expect(focused()).toBe("Rename");
    press("Enter");
    press("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    fireEvent.click(trigger());
    press("Tab");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    // The page's own shortcuts heard none of it.
    expect(page).not.toHaveBeenCalled();
  });

  it("is back on its trigger by the time an item acts, so what that opens returns there", () => {
    let at: Element | null = null;
    render(<DropdownMenu portal={portal} aria-label="Options" icon="…" items={[item("Delete", vi.fn(() => { at = document.activeElement; }))]} />);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(at).toBe(trigger());
  });
});

it("leaves the keys in its footer to what is there", () => {
  render(<DropdownMenu aria-label="Options" icon="…" items={[item("Export")]} footer={<input aria-label="Name" />} />);
  fireEvent.click(trigger());
  const input = screen.getByLabelText("Name");
  input.focus();
  for (const key of ["ArrowDown", "Home", "Tab"]) expect(fireEvent.keyDown(input, { key })).toBe(true);
  expect(screen.getByRole("menu")).toBeInTheDocument();
});

it("takes the focus itself while it has no items", () => {
  render(<DropdownMenu aria-label="Options" icon="…" items={[]} />);
  fireEvent.click(trigger());
  expect(screen.getByRole("menu")).toHaveFocus();
  press("ArrowDown");
  press("Escape");
  expect(trigger()).toHaveFocus();
});
