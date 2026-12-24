import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { SeedControl, type SeedValue } from "./fields";

function Form({ last }: { last?: number | null }) {
  const [seed, setSeed] = useState<SeedValue>({ mode: "random", value: null });
  return <SeedControl value={seed} onChange={setSeed} last={last} />;
}
const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByLabelText("Seed", { selector: "input" });

it("starts Fixed on the last image's seed", () => {
  render(<Form last={123} />);
  press(/^Fixed/);
  expect(field()).toHaveValue(123);
});

it("brings back a seed left for Random, until another image is made", () => {
  const { rerender } = render(<Form last={123} />);
  press(/^Fixed/);
  fireEvent.change(field(), { target: { value: "555" } });
  press(/^Random/);
  press(/^Fixed/);
  expect(field()).toHaveValue(555);
  press(/^Random/);
  rerender(<Form last={999} />);
  press(/^Fixed/);
  expect(field()).toHaveValue(999);
});

it("draws a seed when nothing was made yet", () => {
  render(<Form />);
  press(/^Fixed/);
  expect((field() as HTMLInputElement).value).toMatch(/^\d+$/);
});
