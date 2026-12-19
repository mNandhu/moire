import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { PromptInput } from "./PromptInput";

function Field({ initial, onChange }: { initial: string; onChange: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <PromptInput
      label="Prompt"
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
      suggestions={[]}
      embeddings={[]}
    />
  );
}

describe("PromptInput weight keys", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("raises and lowers the term at the caret with Ctrl+Up / Ctrl+Down", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
    const onChange = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Field initial="1girl, smile" onChange={onChange} />
      </QueryClientProvider>,
    );
    const box = screen.getByRole("combobox", { name: "Prompt" }) as HTMLTextAreaElement;
    box.setSelectionRange(9, 9);
    fireEvent.keyDown(box, { key: "ArrowUp", ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith("1girl, (smile:1.05)");
    box.setSelectionRange(9, 9);
    fireEvent.keyDown(box, { key: "ArrowDown", ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith("1girl, smile");
    // A plain arrow is the caret's.
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

it("briefly outlines just the applied tag without changing the prompt", () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  try {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <PromptInput label="Prompt" value="forest, night" onChange={vi.fn()} suggestions={[]} embeddings={[]}
          flash={{ key: 1, added: true, ranges: [{ start: 8, end: 13 }] }} />
      </QueryClientProvider>,
    );
    expect(container.querySelector(".edit-added")?.textContent).toBe("night");
    act(() => vi.advanceTimersByTime(2400));
    expect(container.querySelector(".edit-added")).toBeNull();
    expect(container.querySelector("textarea")?.value).toBe("forest, night");
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
