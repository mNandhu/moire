import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryInput } from "./QueryInput";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })));
});

function renderBox(q: string, rejected: { q: string; detail: string; back: string | null } | null = null) {
  const onApply = vi.fn();
  const box = (value: string) => (
    <QueryClientProvider client={client}>
      <QueryInput
        q={value}
        onApply={onApply}
        suggestions={[]}
        resources={[]}
        characters={[]}
        libraries={[]}
        outfits={[]}
        context={{ characters: [], libraries: [], outfits: [] } as never}
        rejected={rejected}
      />
    </QueryClientProvider>
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(box(q));
  return { onApply, input: screen.getByRole("combobox", { name: "Search the gallery" }), show: (v: string) => rerender(box(v)) };
}

/** Backspace beside a chip opens it as text; then the text is deleted. */
function clearLast(input: HTMLElement) {
  fireEvent.keyDown(input, { key: "Backspace" });
  fireEvent.change(input, { target: { value: "" } });
}

describe("QueryInput cleared", () => {
  it("applies an empty search on Enter", () => {
    const { onApply, input } = renderBox("cat");
    clearLast(input);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenCalledExactlyOnceWith("", undefined);
  });

  it("applies what is left when one of several terms is deleted", () => {
    const { onApply, input } = renderBox("cat dog");
    clearLast(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenLastCalledWith("cat", undefined);
    clearLast(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenLastCalledWith("", undefined);
  });

  it("applies it when the box is left", () => {
    const { onApply, input } = renderBox("cat");
    clearLast(input);
    fireEvent.blur(input);
    expect(onApply).toHaveBeenCalledExactlyOnceWith("", undefined);
  });

  it("puts the term back on Escape, with nothing to apply", () => {
    const { onApply, input } = renderBox("cat");
    clearLast(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Edit cat" })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
  });

  it("doesn't ask a refused search again when the box is left", () => {
    const { onApply, input, show } = renderBox("outfit:nope", { q: "outfit:nope", detail: "x", back: "cat" });
    show("cat");
    fireEvent.blur(input);
    expect(onApply).not.toHaveBeenCalled();
  });
});
