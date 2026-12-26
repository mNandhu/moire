import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ComponentProps } from "react";
import { ConversationQuick } from "./ConversationQuick";

function mount(props: Partial<ComponentProps<typeof ConversationQuick>> = {}) {
  const all: ComponentProps<typeof ConversationQuick> = {
    checkpoint: { value: "models/one.safetensors", options: ["models/one.safetensors"], onChange: vi.fn() },
    count: { label: "Images", value: 4, onChange: vi.fn() },
    perRequest: { value: 1, onChange: vi.fn() },
    size: { value: { width: 832, height: 1216 }, onChange: vi.fn() },
    steps: { value: 30, workflow: 28 },
    cfg: { value: 6, workflow: 6 },
    onSampling: vi.fn(),
    seed: { mode: "random", value: null },
    onSeed: vi.fn(),
    ...props,
  };
  const client = new QueryClient();
  render(<MemoryRouter><QueryClientProvider client={client}><ConversationQuick {...all} /></QueryClientProvider></MemoryRouter>);
  return all;
}

describe("ConversationQuick", () => {
  it("marks only a value off the workflow's, and puts that one back", () => {
    const p = mount();
    expect(screen.queryByRole("button", { name: "Reset CFG" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset Steps" }));
    expect(p.onSampling).toHaveBeenCalledWith("steps", undefined);
  });

  it("changes the counts in place", () => {
    const p = mount();
    expect(screen.getByRole("button", { name: "Checkpoint" })).toHaveTextContent("one");
    fireEvent.click(screen.getByRole("button", { name: "More Images" }));
    expect(p.count.onChange).toHaveBeenCalledWith(5);
    fireEvent.click(screen.getByRole("button", { name: "More Per request" }));
    expect(p.perRequest!.onChange).toHaveBeenCalledWith(2);
  });

  it("offers the active output's seed in the seed's control", () => {
    const p = mount({ imageSeed: { number: 2, seed: 4242 } });
    fireEvent.click(screen.getByRole("button", { name: "Seed" }));
    fireEvent.click(screen.getByRole("button", { name: /Use #2's seed/ }));
    expect(p.onSeed).toHaveBeenCalledWith({ mode: "fixed", value: 4242 });
    // Closed once taken.
    expect(screen.queryByRole("dialog", { name: "Seed" })).toBeNull();
  });

  it("shows what the workflow sets itself without a control", () => {
    mount({ checkpoint: { value: "fixed.safetensors", onChange: vi.fn() }, size: { fixed: "1024 × 1024" }, perRequest: undefined });
    expect(screen.queryByRole("button", { name: "Checkpoint" })).toBeNull();
    expect(screen.getByText("fixed")).toBeInTheDocument();
    expect(screen.getByText("1024×1024")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More Per request" })).toBeNull();
  });
});
