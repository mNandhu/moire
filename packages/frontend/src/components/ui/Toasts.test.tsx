import { expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { ToastProvider, useToast } from "./Toasts";

it("says a plain toast to a screen reader, an error at once", () => {
  let push: ReturnType<typeof useToast>["push"] = () => {};
  function Grab() {
    push = useToast().push;
    return null;
  }
  render(<ToastProvider><Grab /></ToastProvider>);
  act(() => push("Saved", "success"));
  act(() => push("Not saved", "error"));
  expect(screen.getByRole("status")).toHaveTextContent("Saved");
  expect(screen.getByRole("alert")).toHaveTextContent("Not saved");
});
