import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { AssistantContext } from "@/features/generate/components/AssistantProvider";
import { OutputInsights } from "./OutputInsights";

it("attaches a selected output without remixing and applies only the reviewed field", () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "feedback", "output"], {
    model: "local", summary: "Unexpected glasses", matched: [], missed: [
      { tag: "very_long_hair", verdict: "absent", note: "Bob cut" },
      { tag: "smile", verdict: "absent", note: "Neutral expression" },
    ], unwanted: [], unchecked: [],
    fixes: [{ tag: "glasses", op: "add", where: "negative", status: "known", why: "Not requested" },
      { tag: "very_long_hair", op: "remove", where: "positive", status: "known", why: "Conflicts with bob cut" }],
  });
  const attach = vi.fn();
  function Draft() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "forest" });
    return (
      <AssistantContext.Provider value={{ form, setForm, layers: [], attach, setLatest: vi.fn(),
        settings: { check_generated: false, check_all: false, attach_latest: false, use_taste: true } }}>
        <OutputInsights id="output" />
        <output>{JSON.stringify([form.prompt, form.negative, form.remix])}</output>
      </AssistantContext.Provider>
    );
  }
  render(<QueryClientProvider client={client}><Draft /></QueryClientProvider>);
  expect(screen.getByText("Suggested removal · very long hair")).toBeTruthy();
  expect(screen.queryByText("Missing · very long hair")).toBeNull();
  expect(screen.getByText("Missing · smile")).toBeTruthy();
  fireEvent.click(screen.getByText("Use in assistant"));
  expect(attach).toHaveBeenCalledWith("output");
  fireEvent.click(screen.getByText("Improve prompt"));
  expect(screen.getByText('["forest","",null]')).toBeTruthy();
  fireEvent.click(screen.getByText("Apply"));
  expect(screen.getByText('["forest","glasses",null]')).toBeTruthy();
});

it("keeps a fix applied when another changes the same field", () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "feedback", "output"], {
    model: "local", summary: "Faint", matched: [], missed: [], unwanted: [], unchecked: [],
    fixes: [{ tag: "smile", op: "weight_up", where: "positive", status: "known", why: "Faint" },
      { tag: "very_long_hair", op: "remove", where: "positive", status: "known", why: "Bob cut" },
      { tag: "rain", op: "add", where: "positive", status: "known", why: "Dry" }],
  });
  function Draft() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "smile, very long hair" });
    return (
      <AssistantContext.Provider value={{ form, setForm, layers: [], attach: vi.fn(), setLatest: vi.fn(),
        settings: { check_generated: false, check_all: false, attach_latest: false, use_taste: true } }}>
        <OutputInsights id="output" />
        <input aria-label="Prompt" value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
      </AssistantContext.Provider>
    );
  }
  render(<QueryClientProvider client={client}><Draft /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Improve prompt"));
  for (let left = 3; left; left--) fireEvent.click(screen.getAllByRole("button", { name: "Apply" })[0]);
  expect(screen.getByLabelText("Prompt")).toHaveValue("(smile:1.1), rain");
  expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["Applied · smile", "Applied · very long hair", "Applied · rain"]);
  // Taken back by hand, it can be applied again.
  fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "smile, rain" } });
  expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(1);
});
