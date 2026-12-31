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

beforeEach(() => {
  localStorage.clear();
  press.mockClear();
  localStorage.setItem(PIN_KEY, JSON.stringify({ id: "lib:a.png", width: 2, height: 3 }));
});

it("is pressed, but not by the click that ends a drag", () => {
  show("lib:b.png");
  const button = screen.getByRole("button", { name: "Compare with the pinned image, a.png" });
  const at = (x: number) => ({ clientX: x, clientY: 0, button: 0, isPrimary: true, bubbles: true });
  fireEvent(button, new MouseEvent("pointerdown", at(0)));
  fireEvent(window, new MouseEvent("pointermove", at(3)));
  fireEvent(window, new MouseEvent("pointerup", at(3)));
  fireEvent.click(button);
  expect(press).toHaveBeenCalledWith("lib:a.png");
  expect(localStorage.getItem("moire.compare.pinPlace")).toBeNull();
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
