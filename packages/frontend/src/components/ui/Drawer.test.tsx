import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Drawer } from "./Drawer";

it("closes on a press beside it or Escape, not on a drag that ends there", () => {
  const close = vi.fn();
  render(<Drawer label="Side" side="left" onClose={close}><button>Inside</button></Drawer>);
  const panel = screen.getByRole("dialog", { name: "Side" });
  expect(panel).toHaveFocus();
  const page = panel.parentElement!;
  // Text selected in the panel, let go of over the page.
  fireEvent.mouseDown(screen.getByText("Inside"));
  fireEvent.mouseUp(page);
  fireEvent.click(page);
  expect(close).not.toHaveBeenCalled();
  fireEvent.mouseDown(page);
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(screen.getByText("Inside"), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(2);
});
