import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Feedback } from "../lib/llmApi";
import { Results } from "./FeedbackPanel";

it("lists the prompted tags the tagger saw, leaving out suggested removals", () => {
  const fb = {
    image_id: "x", model: "local", secs: 1, summary: "", matched: ["blue_eyes", "long_hair", "smile"],
    missed: [], unwanted: [], unchecked: [],
    fixes: [{ tag: "smile", op: "remove", where: "positive", status: "known", why: "Conflicts" }],
  } as unknown as Feedback;
  render(<Results fb={fb} />);
  expect(screen.getByText("Seen by the tagger")).toBeTruthy();
  expect(screen.getByText("blue eyes, long hair")).toBeTruthy();
});

it("says what wasn't judged when nothing was", () => {
  const fb = { image_id: "x", model: "local", secs: 1, summary: "", matched: [], missed: [], unwanted: [], unchecked: ["stranger"], fixes: [] } as unknown as Feedback;
  render(<Results fb={fb} />);
  expect(screen.getByText("1 not judged")).toBeTruthy();
  expect(screen.queryByText("Everything asked for is there")).toBeNull();
});
