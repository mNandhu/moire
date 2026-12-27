import { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { Popover } from "./Popover";

function Host({ onDialogClose }: { onDialogClose: () => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open onClose={onDialogClose} ariaLabel="Around">
      <button ref={anchor} onClick={() => setOpen(true)}>Open</button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Small">
        <button aria-haspopup="listbox" aria-expanded="false">List</button>
      </Popover>
    </Dialog>
  );
}

it("takes Escape before the dialog around it, wherever the focus is", () => {
  const close = vi.fn();
  render(<Host onDialogClose={close} />);
  const opener = screen.getByText("Open");
  opener.focus();
  fireEvent.click(opener);
  const small = screen.getByRole("dialog", { name: "Small" });
  // Inside the dialog's own element, so its keys and focus stay in there.
  expect(screen.getByRole("dialog", { name: "Around" })).toContainElement(small);
  // A list open in it goes first.
  screen.getByText("List").setAttribute("aria-expanded", "true");
  fireEvent.keyDown(screen.getByText("List"), { key: "Escape" });
  expect(small).toBeInTheDocument();
  close.mockClear();
  screen.getByText("List").setAttribute("aria-expanded", "false");
  fireEvent.keyDown(opener, { key: "Escape" });
  expect(small).not.toBeInTheDocument();
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(opener, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("closes on a press outside", () => {
  render(<><p>Outside</p><Host onDialogClose={() => {}} /></>);
  fireEvent.click(screen.getByText("Open"));
  fireEvent.mouseDown(screen.getByText("Outside"));
  expect(screen.queryByRole("dialog", { name: "Small" })).toBeNull();
});
