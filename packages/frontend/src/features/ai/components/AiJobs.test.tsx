import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { AiJob } from "@/features/ai/lib/ai";
import { JobRow } from "./AiJobs";

const job = (over: Partial<AiJob>) =>
  ({ id: "1", status: "done", total: 166, done: 166, failed: 0, created_at: Date.now() / 1000, ...over }) as AiJob;

it("opens a job's errors from its failed count", () => {
  render(<JobRow job={job({ status: "error", failed: 2, errors: [{ image_id: "lib:a.png", error: "No such file" }] })} />);
  expect(screen.getByText("Finished with errors")).toHaveClass("sr-only");
  expect(screen.queryByText("No such file")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "2 failed" }));
  expect(screen.getByText("No such file")).toBeInTheDocument();
});

it("says in words what the counts don't", () => {
  render(<><JobRow job={job({ status: "cancelled" })} /><JobRow job={job({ status: "error", total: 0 })} /></>);
  expect(screen.getByText("Cancelled")).not.toHaveClass("sr-only");
  expect(screen.getByText("Finished with errors")).not.toHaveClass("sr-only");
});
