import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSwipe } from "./useSwipe";

const left = vi.fn(), right = vi.fn();
function Host({ from }: { from?: () => boolean }) {
  return <div data-testid="at" {...useSwipe(left, right, from)} />;
}
const swipe = (x: number, y = 0, fingers = 1) => {
  const at = screen.getByTestId("at");
  fireEvent.touchStart(at, { touches: Array.from({ length: fingers }, () => ({ clientX: 100, clientY: 100 })) });
  fireEvent.touchEnd(at, { touches: [], changedTouches: [{ clientX: 100 + x, clientY: 100 + y }] });
};
beforeEach(() => { left.mockClear(); right.mockClear(); });

it("goes the way the finger went", () => {
  render(<Host />);
  swipe(-60);
  expect([left.mock.calls.length, right.mock.calls.length]).toEqual([1, 0]);
  swipe(60, 30);
  expect([left.mock.calls.length, right.mock.calls.length]).toEqual([1, 1]);
});

it("leaves short, slanted and two-finger ones, and those that may not start there", () => {
  const { rerender } = render(<Host />);
  swipe(-40);
  swipe(-60, 50);
  swipe(-60, 0, 2);
  rerender(<Host from={() => false} />);
  swipe(-60);
  expect(left).not.toHaveBeenCalled();
  expect(right).not.toHaveBeenCalled();
});
