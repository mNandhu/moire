import { expect, test } from "@playwright/test";
import { FAKE_LLM, connectFakeLlm, fakeLlmCalls, resetLlm } from "./helpers";

// Generate Manual's Describe box against the fake LLM server
// (servers/fake_llm_server.py): Write gives "garden, smile"; an edit with
// "outdoors" adds snow and lake (the first draft) or scenery (the others),
// one with "frozen" adds snow and lake but the clash check drops lake and
// garden, and "Remove the smile" takes the smile out. Nothing is queued.

test.beforeEach(async ({ request }) => {
  await connectFakeLlm(request);
});

test.afterEach(async ({ request }) => {
  await request.post(`${FAKE_LLM}/fake/reset`);
  await resetLlm(request);
});

test("Describe box writes a prompt, previews edits and applies one; a clashing tag is left out", async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.goto("/generate");
  const prompt = page.getByLabel("Prompt", { exact: true });
  const modes = page.getByRole("group", { name: "Prompt assistant" });
  const writeNew = modes.getByRole("button", { name: "Write new" });
  const editMode = modes.getByRole("button", { name: "Edit prompt" });
  const useButtons = page.getByRole("button", { name: "Use prompt" });

  // An empty prompt has nothing to edit.
  await expect(prompt).toHaveValue("");
  await expect(writeNew).toHaveAttribute("aria-pressed", "true");
  await expect(editMode).toBeDisabled();
  const describe = page.getByRole("textbox", { name: "Describe the image" });
  await describe.fill("A smiling person in a garden");
  await page.getByRole("button", { name: "Write 3 drafts" }).click();
  await expect(useButtons).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByText("Garden scene")).toHaveCount(3);
  // Add puts a draft after the prompt, and the box turns to editing it.
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  await expect(prompt).toHaveValue(/garden.*smile/);
  await expect(useButtons).toHaveCount(0);
  await expect(editMode).toHaveAttribute("aria-pressed", "true");

  // Use prompt takes the place of what is there.
  await writeNew.click();
  await prompt.fill("scenery");
  await describe.fill("A smiling person in a garden");
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await expect(useButtons).toHaveCount(1, { timeout: 30_000 });
  await useButtons.click();
  await expect(prompt).toHaveValue(/garden.*smile/);
  await expect(prompt).not.toHaveValue(/scenery/);

  // Three previewed edits, each an option of its own; dismissed, gone.
  const change = page.getByRole("textbox", { name: "Describe changes to the current prompt" });
  await change.fill("Make it outdoors");
  await page.getByRole("button", { name: "Preview 3 edits" }).click();
  await expect(page.getByText("Option 3")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("+ snow")).toBeVisible();
  await expect(page.getByText("+ scenery")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Apply", exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Option 3")).toHaveCount(0);
  await expect(prompt).not.toHaveValue(/snow/);

  // The clash check reads the edited prompt back: the lake it adds and the
  // garden already there contradict the snow, so both go.
  await change.fill("A frozen lake");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByText("+ snow")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("− garden")).toBeVisible();
  await expect(page.getByText("+ lake")).toHaveCount(0);
  expect(await fakeLlmCalls(request)).toContain("read_back");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(prompt).toHaveValue(/snow/);
  await expect(prompt).not.toHaveValue(/garden|lake/);
  await expect(page.getByRole("status").filter({ hasText: "Removed" })).toContainText("garden");
  await expect(change).toHaveValue("");

  // A plain edit: previewed, then applied.
  await change.fill("Remove the smile");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByText("− smile")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(prompt).not.toHaveValue(/smile/);
  await expect(prompt).toHaveValue(/snow/);
});
