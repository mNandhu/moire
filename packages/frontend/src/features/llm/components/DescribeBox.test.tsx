import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { DescribeBox } from "./DescribeBox";

afterEach(() => vi.unstubAllGlobals());

it("previews a diagnosis before applying positive and negative tag edits together", async () => {
  const client = new QueryClient();
  client.setQueryData(["llm", "status"], { configured: true, ok: true, vision: true });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ variants: [{
    changes: [{ before: "cross_swimsuit", after: "swimsuit" }],
    negative: [{ before: "", after: "cross" }],
    characters: [], reason: "The symbol is unintended.",
  }] })));
  function Draft() {
    const [form, setForm] = useState({ ...DEFAULT_FORM, prompt: "cross_swimsuit, smile", negative: "rain" });
    return <>
      <DescribeBox form={form} setForm={setForm} layers={[]} onApply={vi.fn()} />
      <output>{form.prompt} / {form.negative}</output>
    </>;
  }
  render(<QueryClientProvider client={client}><Draft /></QueryClientProvider>);
  fireEvent.click(screen.getByText("Edit prompt"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "The model misunderstood the swimsuit" } });
  fireEvent.click(screen.getByText("Preview"));
  expect(await screen.findByText("The symbol is unintended.")).toBeTruthy();
  expect(screen.getByText("Negative · + cross")).toBeTruthy();
  expect(screen.getByText("cross_swimsuit, smile / rain")).toBeTruthy();
  fireEvent.click(screen.getByText("Apply"));
  expect(screen.getByText("swimsuit, smile / rain, cross")).toBeTruthy();
});
