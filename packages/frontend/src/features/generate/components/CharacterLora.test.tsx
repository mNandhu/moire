import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CharacterLora } from "./CharacterBlock";

afterEach(cleanup);
const lora = { stem: "her_lora", file: "her_lora.safetensors", strength: 0.7, images: 3, bases: [], edited: false };

it("steps the strength from the card", () => {
  const onStrength = vi.fn();
  render(<CharacterLora lora={lora} onStrength={onStrength} switched={{ off: false, toggle: () => {} }} />);
  fireEvent.click(screen.getByRole("button", { name: "More her_lora strength" }));
  expect(onStrength).toHaveBeenCalledWith(0.75);
});

it("is off, with nothing to set, on a workflow that takes no LoRAs", () => {
  render(<CharacterLora lora={lora} onStrength={() => {}} switched={{ off: false, toggle: () => {} }} blocked="No place for LoRAs" />);
  expect(screen.getByText("Off for this workflow")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Use her_lora" })).toBeNull();
  expect(screen.queryByRole("spinbutton")).toBeNull();
});
