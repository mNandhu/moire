import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/ui/Toasts";
import { FloatingPin } from "./FloatingPin";
import { PIN_KEY, readPinned } from "../lib/pin";

const press = vi.fn();
const show = (current?: string) => render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <FloatingPin current={current} name="Compare with the pinned image" onPress={press} />
    </ToastProvider>
  </QueryClientProvider>,
);

/** jsdom has no PointerEvent. */
const pointer = (type: string, x: number) =>
  Object.assign(new MouseEvent(type, { clientX: x, clientY: 0, button: 0, bubbles: true }), { isPrimary: true });

beforeEach(() => {
  localStorage.clear();
  press.mockClear();
  localStorage.setItem(PIN_KEY, JSON.stringify({ id: "lib:a.png", width: 2, height: 3 }));
});

it("is pressed, but not by the click that ends a drag", () => {
  show("lib:b.png");
  const button = screen.getByRole("button", { name: "Compare with the pinned image, a.png" });
  fireEvent(button, pointer("pointerdown", 0));
  fireEvent(window, pointer("pointermove", 3));
  fireEvent(window, pointer("pointerup", 3));
  fireEvent.click(button);
  expect(press).toHaveBeenCalledWith("lib:a.png");
  expect(localStorage.getItem("moire.compare.pinPlace")).toBeNull();
});

it("answers the keyboard after a drag, whose own click is not a press", () => {
  show("lib:b.png");
  const button = screen.getByRole("button", { name: "Compare with the pinned image, a.png" });
  fireEvent(button, pointer("pointerdown", 0));
  fireEvent(window, pointer("pointermove", 80));
  fireEvent(window, pointer("pointerup", 80));
  fireEvent.click(button, { detail: 1 });
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(button, { detail: 0 });
  expect(press).toHaveBeenCalledOnce();
});

it("isn't shown over itself, and is let go by its button", () => {
  const view = show("lib:a.png");
  expect(screen.queryByRole("group", { name: "Pinned image" })).toBeNull();
  view.unmount();
  show();
  fireEvent.click(screen.getByRole("button", { name: "Unpin" }));
  expect(readPinned()).toBeNull();
  expect(screen.queryByRole("group", { name: "Pinned image" })).toBeNull();
});
