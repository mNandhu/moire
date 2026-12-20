import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { AssistantContext } from "./AssistantProvider";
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
        settings: { show_insights: true, suggest_fixes: true, check_generated: false, check_all: false, attach_latest: false, use_taste: true } }}>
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
