import { expect, test, type Page } from "@playwright/test";
import { API, imageById, imageByPath, libraries, sandbox, viewOpened } from "./helpers";

const tiles = "[data-tile-index]";
const SEARCH = "Search tags, characters, files, libraries…";
/** The gallery's search query, as the URL holds it. */
const qOf = (page: Page) => new URL(page.url()).searchParams.get("q");

test("the feed pages in the rest of the library on scroll", async ({ page }) => {
  const pages: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === `${API}/images`) pages.push(url.searchParams.get("cursor") ?? "");
  });
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  expect(pages[0]).toBe("");

  // The newest first: the six generated images lead, the filler follows.
  const last = page.locator(`[data-tile-index="${sandbox().images - 1}"]`);
  await page.locator(tiles).first().hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 4000);
      return last.count();
    })
    .toBe(1);
  // The rest came from a keyset page: a request carrying the server's cursor.
  expect(pages.some((c) => c !== "")).toBe(true);
});

test("searching a tag filters the gallery and the URL", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();

  const search = page.getByPlaceholder(SEARCH);
  await search.fill("blue_hair");
  await search.press("Enter");

  // A typed tag matches any kind (AI, manual or prompt).
  await expect.poll(() => qOf(page)).toBe("blue_hair");
  await expect(page.locator(tiles)).toHaveCount(2);

  // The URL alone rebuilds the same view.
  await page.reload();
  await expect(page.locator(tiles)).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Remove blue hair" })).toBeVisible();
  // The chip says the tag's group.
  await expect(page.getByText("Hair color", { exact: true })).toBeVisible();
});

test("the search offers every tag holding the text, and files by name", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const search = page.getByPlaceholder(SEARCH);

  // Not a tag of its own: the first section is every tag holding it.
  await search.fill("hair");
  const partialHeader = page.getByRole("button", { name: "Partial match, hide" });
  await expect(partialHeader).toBeVisible();
  // The server's rows come last; count once they are in.
  await expect(page.getByRole("button", { name: "Prompt contains, hide" })).toBeVisible();
  // A section folds from its header, its rows out of the list the keys walk.
  const rows = page.getByRole("option");
  const before = await rows.count();
  await partialHeader.click();
  await expect(rows).toHaveCount(before - 1);
  await page.getByRole("button", { name: "Partial match, show" }).click();
  await expect(rows).toHaveCount(before);
  await search.press("Enter");
  await expect.poll(() => qOf(page)).toBe("*hair*");
  await expect(page.getByRole("button", { name: "Remove hair" })).toBeVisible();
  await page.getByRole("button", { name: "Remove hair" }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);

  // A file name, from the image search, under its own label (a quote keeps
  // the space from ending the term).
  await search.fill('"filler 04');
  await expect(page.getByRole("button", { name: "Files, hide" })).toBeVisible();
  const file = page.getByRole("option").filter({ hasText: "filler_04" });
  await expect(file).toBeVisible();
  await file.click();
  await expect.poll(() => qOf(page)).toBe('file:"filler 04"');
  await expect(page.locator(tiles)).toHaveCount(10);
});

test("mid-word, Enter takes the tag and Shift+Enter every tag holding the text", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const search = page.getByPlaceholder(SEARCH);

  // `whit` is half of a tag: Enter takes it, the partial match leads the list.
  await search.fill("whit");
  await expect(page.getByRole("button", { name: "Partial match, hide" })).toBeVisible();
  const partial = page.getByRole("option").filter({ hasText: "Shift+Enter" });
  await expect(partial).toBeVisible();
  await search.press("Enter");
  await expect.poll(() => qOf(page)).toMatch(/^white_/);
  await page.getByRole("button", { name: /^Remove white / }).click();

  await search.fill("whit");
  await search.press("Shift+Enter");
  await expect.poll(() => qOf(page)).toBe("*whit*");
});

test("a workflow, named on the Rules page, is found by its name and filters the gallery", async ({ page, request }) => {
  // flow/flow.png's editor workflow (servers/start_backend.py FLOW_ID).
  const id = "e2e-flow-0001";
  const name = (n: string) => request.put(`${API}/rules/workflows/${id}/name`, { data: { name: n } });
  expect((await name("E2E Flow")).ok()).toBeTruthy();
  try {
    await page.goto("/");
    await expect(page.locator(tiles).first()).toBeVisible();
    await page.getByPlaceholder(SEARCH).fill("e2e flo");
    await expect(page.getByRole("button", { name: "Workflows, hide" })).toBeVisible();
    await page.getByRole("option").filter({ hasText: "E2E Flow" }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]workflow=${id}(&|$)`));
    // The filter's own chip, not a search-box chip.
    await expect(page.getByRole("button", { name: /Workflow: E2E Flow/ })).toBeVisible();
  } finally {
    await name("");
  }
});

test("OR, NOT and brackets combine any kind of search term", async ({ page }) => {
  // blue_hair is on two images, `filler 04` names ten others.
  await page.goto(`/?q=${encodeURIComponent('blue_hair file:"filler 04"')}`);
  await expect(page.getByText(/^Nothing matches your search$/)).toBeVisible();
  await page.goto(`/?q=${encodeURIComponent('blue_hair or file:"filler 04"')}`);
  await expect(page.locator(tiles)).toHaveCount(12);
  // The operator shows between the chips.
  await expect(page.getByRole("button", { name: "Edit or" })).toBeVisible();
  // NOT a bracket: the ten files, less the one named filler_040.
  await page.goto(`/?q=${encodeURIComponent('file:"filler 04" -(file:filler_040 or blue_hair)')}`);
  await expect(page.locator(tiles)).toHaveCount(9);
  await expect(page.getByRole("button", { name: "Edit not (" })).toBeVisible();
});

test("the query is typed like a log search, and a chip opens back into text", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const search = page.getByPlaceholder(SEARCH);
  await search.click();
  // A space ends each term; `or` stays an operator.
  await page.keyboard.type('blue_hair or file:"filler 04" ');
  await expect.poll(() => qOf(page)).toBe('blue_hair or file:"filler 04"');
  await expect(page.locator(tiles)).toHaveCount(12);

  // An unfinished query is marked and leaves the last one applied.
  // The placeholder goes with the first chip: find the box by its list.
  const box = page.locator('input[aria-autocomplete="list"]').first();
  await box.pressSequentially("or ");
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await expect.poll(() => qOf(page)).toBe('blue_hair or file:"filler 04"');
  await box.press("Backspace");
  await expect(box).toHaveValue("or");
  await box.fill("");
  await expect(box).not.toHaveAttribute("aria-invalid", "true");

  // Clicking a chip edits it as text; Escape puts it back.
  await page.getByRole("button", { name: "Edit blue hair" }).click();
  await expect(box).toHaveValue("blue_hair");
  await box.press("Escape");
  await box.press("Escape");
  await expect(page.getByRole("button", { name: "Edit blue hair" })).toBeVisible();
  // Edited and committed, the query follows.
  await page.getByRole("button", { name: "Edit blue hair" }).click();
  await box.fill("-blue_hair");
  await box.press("Enter");
  await expect.poll(() => qOf(page)).toBe('-blue_hair or file:"filler 04"');
});

test("clearing the search and pressing Enter shows everything again, the filters kept", async ({ page }) => {
  await page.goto("/?q=blue_hair&sort=top");
  await expect(page.locator(tiles)).toHaveCount(2);
  const box = page.locator('input[aria-autocomplete="list"]').first();
  // Backspace opens the last chip as text; cleared, Enter drops the term.
  await box.click();
  await box.press("Backspace");
  await expect(box).toHaveValue("blue_hair");
  await box.fill("");
  await box.press("Enter");
  await expect.poll(() => qOf(page)).toBeNull();
  await expect.poll(() => page.locator(tiles).count()).toBeGreaterThan(2);
  expect(new URL(page.url()).searchParams.get("sort")).toBe("top");

  // Opened with a click and left empty, the same.
  await page.goto("/?q=blue_hair");
  await page.getByRole("button", { name: "Edit blue hair" }).click();
  await box.fill("");
  await box.blur();
  await expect.poll(() => qOf(page)).toBeNull();
});

test("a file name runs on past a space while only file rows match", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const search = page.getByPlaceholder(SEARCH);
  await search.click();
  // No tag holds `filler`: the space stays in the term, unquoted.
  await search.pressSequentially("filler 04");
  await expect(search).toHaveValue("filler 04");
  await page.getByRole("option").filter({ hasText: "filler_04" }).click();
  await expect.poll(() => qOf(page)).toBe('file:"filler 04"');
  await expect(page.locator(tiles)).toHaveCount(10);
});

test("a file name left typed stays one term when the box loses focus", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const search = page.getByPlaceholder(SEARCH);
  await search.click();
  await search.pressSequentially("filler 04");
  await expect(page.getByRole("option").filter({ hasText: "filler_04" }).first()).toBeVisible();
  await search.blur();
  await expect.poll(() => qOf(page)).toBe('file:"filler 04"');
  await expect(page.locator(tiles)).toHaveCount(10);
});

test("a search the server refuses goes back to the last one, the box keeping it marked", async ({ page }) => {
  await page.goto(`/?q=blue_hair`);
  await expect(page.locator(tiles)).toHaveCount(2);
  const box = page.locator('input[aria-autocomplete="list"]').first();
  await box.click();
  await box.pressSequentially("outfit:nope");
  await box.press("Enter");
  // Said in a toast; the gallery stays on the last search that loaded.
  await expect(page.getByText("Can't search that: No outfit is called \u201cnope\u201d")).toBeVisible();
  await expect.poll(() => qOf(page)).toBe("blue_hair");
  await expect(page.locator(tiles)).toHaveCount(2);
  // The box still shows the refused search, marked, to fix.
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Remove nope" }).click();
  await expect(box).not.toHaveAttribute("aria-invalid", "true");
});

test("a link with a search the server refuses says why instead of showing everything", async ({ page }) => {
  await page.goto(`/?q=${encodeURIComponent("outfit:nope")}`);
  await expect(page.getByText("This search can't run")).toBeVisible();
  await expect(page.getByRole("paragraph").filter({ hasText: "No outfit is called \u201cnope\u201d" })).toBeVisible();
  await expect(page.locator(tiles)).toHaveCount(0);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.locator(tiles).first()).toBeVisible();
});

test("Prompt contains finds images by any words of their prompt", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  await page.getByPlaceholder(SEARCH).fill('"on ruins');
  await expect(page.getByRole("button", { name: "Prompt contains, hide" })).toBeVisible();
  // The row shows the newest prompt's words around the text.
  await page.getByRole("option").filter({ hasText: "broken pillar" }).click();
  await expect.poll(() => qOf(page)).toBe('in-prompt:"on ruins"');
  await expect(page.locator(tiles)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Remove on ruins" })).toBeVisible();
});

test("an empty gallery offers each way out: clear filters, all libraries, clear search", async ({ page, request }) => {
  const [lib] = await libraries(request);
  await page.goto(`/?library_id=${encodeURIComponent(lib._id)}&q=no_such_tag&min_score=5`);
  const empty = page.getByText(/^Nothing in .+ matches your search with these filters$/);
  await expect(empty).toBeVisible();
  // A library-scoped search never sends you off to the Libraries page.
  await expect(page.getByRole("link", { name: "Go to Libraries" })).toHaveCount(0);

  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/min_score/);
  await expect(page.getByText(/^Nothing in .+ matches your search$/)).toBeVisible();

  await page.getByRole("button", { name: "Search all libraries" }).click();
  await expect(page).not.toHaveURL(/library_id/);
  await expect(page.getByText("Nothing matches your search")).toBeVisible();

  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page.locator(tiles).first()).toBeVisible();
});

test("Ctrl+K finds an image by its file name and opens it", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "Search", exact: true });
  // A space for the underscore, like tags.
  await search.fill("filler 042");
  const hit = page.getByRole("option", { name: /filler_042\.png/ });
  await expect(hit).toBeVisible();
  await expect(page.getByRole("option", { name: /filler_043\.png/ })).toHaveCount(0);
  await search.press("Enter");
  await expect(page).toHaveURL(/\/image\/[^?]*filler_042\.png/);
});

test("Ctrl+K lists every file matching a name past the ones it shows", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "Search", exact: true });
  await search.fill("filler 04");
  const all = page.getByRole("option", { name: /All files matching “filler 04”/ });
  await expect(all).toBeVisible();
  await all.click();
  await expect.poll(() => qOf(page)).toBe('file:"filler 04"');
  // filler_040 .. filler_049: more than the five Ctrl+K shows.
  await expect(page.locator(tiles)).toHaveCount(10);
});

test("selection mode shows the tile checkboxes, from the toolbar and the phone menu", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  const checkboxes = page.getByRole("button", { name: "Select", exact: true });
  await expect(checkboxes).toHaveCount(0);

  await page.getByRole("button", { name: "Select images" }).click();
  await expect(checkboxes.first()).toBeVisible();
  await page.getByRole("button", { name: "Done selecting" }).click();
  await expect(checkboxes).toHaveCount(0);

  // Phones fold grouping and selection into the View options menu.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "View options" }).click();
  await page.getByRole("menuitem", { name: "Select images" }).click();
  await expect(checkboxes.first()).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(checkboxes).toHaveCount(0);
});

test("Edit tags adds and removes a manual tag on a whole Select all", async ({ page, request }) => {
  const n = sandbox().images;
  const edit = async (box: string, verb: RegExp) => {
    await page.getByRole("button", { name: `${n} selected` }).click();
    await page.getByRole("menuitem", { name: "Edit tags" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Edit tags on ${n} images`);
    const input = dialog.getByPlaceholder(box);
    await input.fill("e2e bulk");
    await input.press("Enter");
    await dialog.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText(verb)).toBeVisible();
    await expect(dialog).toBeHidden();
  };
  const tagged = async () => {
    const r = await request.get(`${API}/images/ids`, { params: { q: "manual:e2e_bulk" } });
    return (await r.json()).ids.length;
  };

  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  await page.getByRole("button", { name: "Select images" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(page.getByRole("button", { name: `${n} selected` })).toBeVisible();

  try {
    await edit("Type a tag, Enter to add", new RegExp(`Updated tags on ${n} of ${n} images`));
    expect(await tagged()).toBe(n);

    // Taken off again in the UI, so the sandbox library is as the other specs expect it.
    await edit("Tags to take off these images", new RegExp(`Updated tags on ${n} of ${n} images`));
    expect(await tagged()).toBe(0);
  } finally {
    // And through the API if a step above failed with the tag still on.
    const ids = (await (await request.get(`${API}/images/ids`, { params: { q: "manual:e2e_bulk" } })).json()).ids;
    if (ids.length) await request.post(`${API}/tags/bulk`, { data: { image_ids: ids, remove: ["e2e_bulk"] } });
  }
});

test("an address no page answers says so, with a way back", async ({ page }) => {
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "All Images" }).last().click();
  await expect(page).toHaveURL(/\/$/);
});

test("shuffle orders the gallery at random and Reshuffle deals a new order", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();
  await expect(page.getByRole("radio", { name: "Reshuffle" })).toHaveCount(0);

  await page.getByRole("radio", { name: "Shuffled" }).click();
  await expect(page).toHaveURL(/[?&]sort=shuffle(&|$)/);
  await expect(page.locator(tiles).first()).toBeVisible();
  // The first tiles' file paths (their alt text), in grid order.
  const firstIds = async () =>
    page.locator(tiles).evaluateAll((els) =>
      els
        .map((e) => [Number(e.getAttribute("data-tile-index")), e.querySelector("img[alt]")?.getAttribute("alt")] as const)
        .sort((a, b) => a[0] - b[0])
        .slice(0, 12)
        .map(([, alt]) => alt),
    );
  const before = await firstIds();

  const reshuffled = page.waitForResponse((r) => r.url().includes(`${API}/images/reshuffle`));
  const refetched = page.waitForRequest(
    (r) => new URL(r.url()).pathname === `${API}/images` && new URL(r.url()).searchParams.get("sort") === "shuffle",
  );
  // Shuffle, once on, deals again in place.
  await page.getByRole("radio", { name: "Reshuffle" }).click();
  expect((await reshuffled).ok()).toBe(true);
  await refetched;
  // Twelve tiles in the same order again is a one in billions chance.
  await expect.poll(firstIds).not.toEqual(before);
});

test("on a tablet the view's arrows stay clickable beside the image and the details panel", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/");
  await page.locator('[data-tile-index="1"]').click();
  await viewOpened(page);
  const arrows = [
    page.getByRole("button", { name: "Previous", exact: true }),
    page.getByRole("button", { name: "Next", exact: true }),
  ];
  const showDetails = page.getByRole("button", { name: "Show details" });
  const collapse = page.getByRole("button", { name: "Collapse panel" });
  // The panel opens as last left: wait for either state before choosing.
  await expect(showDetails.or(collapse).first()).toBeVisible();
  if (await showDetails.isVisible()) await showDetails.click();
  await expect(page.getByRole("region", { name: "Image details" })).toBeInViewport();
  // A trial click fails when something else (the panel, the image) would take it.
  for (const arrow of arrows) await arrow.click({ trial: true, timeout: 3000 });

  await collapse.click();
  for (const arrow of arrows) await arrow.click({ trial: true, timeout: 3000 });
});

test("Random image opens a random image and steps through more of them", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(tiles).first()).toBeVisible();

  await page.getByRole("button", { name: "Random image" }).click();
  await expect(page).toHaveURL(/\/image\//);
  const first = page.url();
  // The view is up, holding its run of random picks, before a key goes in.
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(first);
  await expect(page).toHaveURL(/\/image\//);

  // R from the gallery does the same.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/\/image\//);
  await page.keyboard.press("r");
  await viewOpened(page);

  // R in the view picks again in place, opened from a tile too, and one
  // Escape still lands back on the gallery.
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/\/image\//);
  await page.locator(tiles).first().click();
  await expect(page).toHaveURL(/\/image\//);
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  const opened = new URL(page.url()).pathname;
  const picked = page.waitForResponse((r) => r.url().includes("/api/v1/images/random"));
  await page.keyboard.press("r");
  expect((await picked).ok()).toBe(true);
  // Never the image already open.
  await expect.poll(() => new URL(page.url()).pathname).not.toBe(opened);
  await expect(page).toHaveURL(/\/image\//);
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(tiles).first()).toBeVisible();
});

test("the filter panel stays open while filters are picked, a Made range among them", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Show filters" }).click();
  const panel = page.getByRole("dialog", { name: "Filters" });

  // Picking an option leaves the panel open for the next filter.
  await panel.getByRole("button", { name: "Made filter" }).click();
  await page.getByRole("option", { name: /Custom range/ }).click();
  await expect(panel).toBeVisible();

  // From: today, by keyboard (the month opens on it).
  await panel.getByRole("button", { name: "Made from" }).click();
  await expect(page.getByRole("dialog", { name: "Made from" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/[?&]made_from=\d+/);
  await expect(panel.getByRole("button", { name: /^Made from: / })).toBeVisible();

  // To: today too, by mouse, through Today.
  await panel.getByRole("button", { name: "Made to" }).click();
  await page.getByRole("dialog", { name: "Made to" }).getByRole("button", { name: "Today" }).click();
  await expect(page).toHaveURL(/[?&]made_to=\d+/);

  await page.getByRole("button", { name: "Hide filters" }).click();
  await expect(page.getByRole("button", { name: /^Remove filter: Made [A-Z][a-z]{2} \d+/ })).toBeVisible();
});

test("pointing at a tile and pressing 1-5 or X scores or quarantines it in place", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator(tiles).nth(2)).toBeVisible();
  const scoredId = (await page.locator(tiles).nth(1).getAttribute("data-tile-id"))!;
  const droppedId = (await page.locator(tiles).nth(2).getAttribute("data-tile-id"))!;
  // By id: the tiles' indexes shift once one leaves the feed.
  const scored = page.locator(`[data-tile-id="${scoredId}"]`);
  const dropped = page.locator(`[data-tile-id="${droppedId}"]`);
  const before = (await imageById(request, scoredId)).score ?? 0;
  try {
    await scored.hover();
    await page.keyboard.press("3");
    await expect.poll(async () => (await imageById(request, scoredId)).score).toBe(3);
    // The tile shows it, still in the gallery: no image view opened.
    await expect(scored.getByLabel("Score 3 of 5")).toBeVisible();
    await expect(page).not.toHaveURL(/\/image\//);
    // Its own score again clears it; held down, a key counts once.
    await page.keyboard.press("3");
    await expect(scored.getByLabel(/^Score/)).toHaveCount(0);
    await expect.poll(async () => (await imageById(request, scoredId)).score).toBe(0);
    await page.keyboard.down("2");
    await page.keyboard.down("2");
    await page.keyboard.up("2");
    await expect.poll(async () => (await imageById(request, scoredId)).score).toBe(2);

    await dropped.hover();
    await page.keyboard.press("x");
    const name = droppedId.split(/[\\/]/).pop()!;
    await expect(page.getByText(`Quarantined ${name}`)).toBeVisible();
    await expect(dropped).toHaveCount(0);
    await expect.poll(async () => (await request.get(`${API}/images/${encodeURIComponent(droppedId)}`)).json()).toMatchObject({
      quarantined: true,
    });
  } finally {
    await request.post(`${API}/images/${encodeURIComponent(scoredId)}/score`, { data: { score: before } });
    await request.post(`${API}/images/${encodeURIComponent(droppedId)}/quarantine`, { data: { quarantined: false } });
  }
});

test("Ctrl+Z takes back the last scores and quarantines, a selection's in one press", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator(tiles).nth(2)).toBeVisible();
  const order = () =>
    page.locator("[data-tile-id]").evaluateAll((els) =>
      els
        .sort((a, b) => Number(a.getAttribute("data-tile-index")) - Number(b.getAttribute("data-tile-index")))
        .slice(0, 3)
        .map((el) => el.getAttribute("data-tile-id")!),
    );
  const ids = await order();
  const [a, b] = ids;
  const name = (id: string) => id.split(/[\\/]/).pop()!;
  const row = async (id: string) =>
    (await (await request.get(`${API}/images/${encodeURIComponent(id)}`)).json()) as { score: number | null; quarantined: boolean };
  const before = (await row(a)).score ?? 0;
  const set = (id: string, what: string, data: object) =>
    request.post(`${API}/images/${encodeURIComponent(id)}/${what}`, { data });
  try {
    await set(a, "score", { score: 2 });
    await page.reload();
    const tile = (id: string) => page.locator(`[data-tile-id="${id}"]`);
    await tile(a).hover();
    await page.keyboard.press("5");
    await expect(tile(a).getByLabel("Score 5 of 5")).toBeVisible();
    await tile(b).hover();
    await page.keyboard.press("x");
    await expect(tile(b)).toHaveCount(0);

    // The search keeps its own Ctrl+Z.
    const search = page.getByPlaceholder(/^Search tags/);
    await search.click();
    await page.keyboard.press("Control+z");
    await expect(page.getByText(/^Undone/)).toHaveCount(0);
    await search.press("Escape");
    await search.blur();

    await page.keyboard.press("Control+z");
    await expect(page.getByText(`Undone: ${name(b)} out of quarantine`)).toBeVisible();
    await expect.poll(order).toEqual(ids);
    await page.keyboard.press("Control+z");
    await expect(page.getByText(`Undone: ${name(a)} back to score 2`)).toBeVisible();
    await expect(tile(a).getByLabel("Score 2 of 5")).toBeVisible();
    await expect.poll(async () => (await row(a)).score).toBe(2);

    // Changed elsewhere since: that stays.
    await tile(a).hover();
    await page.keyboard.press("4");
    await expect.poll(async () => (await row(a)).score).toBe(4);
    await set(a, "score", { score: 1 });
    await page.keyboard.press("Control+z");
    await expect(page.getByText(`Not undone: ${name(a)} changed since`)).toBeVisible();
    expect((await row(a)).score).toBe(1);

    // Two selected and quarantined together come back together.
    await page.keyboard.press("s");
    for (const id of [a, b]) await tile(id).getByRole("button", { name: "Select" }).click();
    await page.getByRole("button", { name: "2 selected" }).click();
    await page.getByRole("menuitem", { name: "Quarantine" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Quarantine" }).click();
    await expect(page.getByText("Quarantined 2 images")).toBeVisible();
    await expect(tile(a)).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expect(page.getByText("Undone: 2 images out of quarantine")).toBeVisible();
    await expect.poll(order).toEqual(ids);
  } finally {
    await set(a, "score", { score: before });
    for (const id of [a, b]) await set(id, "quarantine", { quarantined: false });
  }
});

test("in the quarantined view, pointing at a tile and pressing X restores it", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "filler_010");
  const flag = (q: boolean) =>
    request.post(`${API}/images/${encodeURIComponent(_id)}/quarantine`, { data: { quarantined: q } });
  expect((await flag(true)).ok()).toBeTruthy();
  try {
    await page.goto("/?quarantined=1");
    const tile = page.locator(`[data-tile-id="${_id}"]`);
    await expect(tile).toBeVisible();
    await tile.hover();
    await page.keyboard.press("x");
    await expect(page.getByText(`Restored ${_id.split(/[\\/]/).pop()}`)).toBeVisible();
    await expect(tile).toHaveCount(0);
    await expect.poll(async () => (await request.get(`${API}/images/${encodeURIComponent(_id)}`)).json()).toMatchObject({
      quarantined: false,
    });
  } finally {
    await flag(false);
  }
});
