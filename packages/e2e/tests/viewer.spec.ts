import { expect, test, type Locator } from "@playwright/test";
import { API, imageById, imageByPath, viewerUrl } from "./helpers";

test("the Tags tab shows prompt weights", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(_id));
  await page.getByRole("tab", { name: /^Tags/ }).click();
  const panel = page.getByRole("tabpanel");
  // (red_scarf:1.3) and [blurry] (1 / 1.1); unweighted tags carry no number.
  await expect(panel.getByRole("link", { name: "red scarf1.3" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "blurry0.91" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "smile", exact: true })).toBeVisible();
});

test("clip skip shows with the other metadata, counted as ComfyUI does", async ({ page, request }) => {
  // The file says A1111's "Clip skip: 2".
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(_id));
  await expect(page.getByRole("button", { name: "CFG 7", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Clip skip -2", exact: true })).toBeVisible();
});

test("an image without generation data keeps its tabs, opening on Tags", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  await page.route(`**${API}/images/${encodeURIComponent(_id)}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), gen: null } });
  });
  await page.goto(viewerUrl(_id));
  const tabs = page.getByRole("tablist", { name: "Image details" });
  await expect(tabs.getByRole("tab", { name: /^Tags/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Add tags" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("bare.png") });
  await tabs.getByRole("tab", { name: "Generation" }).click();
  await expect(page.getByText("No generation data in this file.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Width \d/ })).toBeVisible();
});

test("a ComfyUI prompt escaped twice reads as ComfyUI reads it", async ({ page, request }) => {
  // furina_63 keeps the prompt as it was queued: `furina \\(genshin impact\\)`
  // and an escaped `\(shallow depth of field:1.4\)`. ComfyUI reads both as
  // text, so one character tag and no weight.
  const { _id } = await imageByPath(request, "furina/furina_63.png");
  await page.goto(viewerUrl(_id));
  await page.getByRole("tab", { name: /^Tags/ }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("link", { name: "furina (genshin impact)", exact: true })).toBeVisible();
  await expect(panel.getByRole("link", { name: /^shallow depth of field1\.4$/ })).toHaveCount(0);
  // Its twin furina_41 has the prompt written right: the weight shows.
  const twin = await imageByPath(request, "furina/furina_41.png");
  await page.goto(viewerUrl(twin._id));
  await page.getByRole("tab", { name: /^Tags/ }).click();
  await expect(panel.getByRole("link", { name: "shallow depth of field1.4" })).toBeVisible();
});

test("tags added in the viewer are saved as manual tags", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "weighted/weighted.png");
  await page.goto(viewerUrl(_id));
  await page.getByRole("tab", { name: /^Tags/ }).click();
  const panel = page.getByRole("tabpanel");
  // In the tab bar, above the tags.
  await page.getByRole("button", { name: "Add tags" }).click();
  const input = panel.getByRole("combobox", { name: "Add tags" });
  // The tag being typed is completed from the library's tags: Enter (or
  // Tab) takes the highlighted one rather than adding the fragment.
  await input.fill("e2e manual, smi");
  await expect(page.getByRole("option", { name: /^smile/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("e2e manual, smile, ");
  // Escape hides the list and keeps the text.
  await input.fill("e2e manual, smi");
  await input.press("Escape");
  await expect(page.getByRole("option", { name: /^smile/ })).toHaveCount(0);
  await expect(input).toHaveValue("e2e manual, smi");
  await input.fill("e2e manual, cozy");
  await input.press("Enter");
  await expect(panel.getByRole("link", { name: "e2e manual" })).toBeVisible();
  await expect(panel.getByRole("link", { name: "cozy", exact: true })).toBeVisible();

  // Stored canonical (underscores), as manual tags, next to the prompt ones.
  const { tags } = await imageById(request, _id);
  expect(tags).toEqual(expect.arrayContaining(["manual:e2e_manual", "manual:cozy", "prompt:smile"]));

  await page.reload();
  await page.getByRole("tab", { name: /^Tags/ }).click();
  await expect(page.getByRole("tabpanel").getByRole("link", { name: "e2e manual" })).toBeVisible();

  // Your own tags can be taken off again; the prompt's stay.
  await page.getByRole("button", { name: "Add tags" }).click();
  await panel.getByRole("button", { name: "Remove cozy" }).click();
  await expect(panel.getByRole("link", { name: "cozy", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Remove smile" })).toHaveCount(0);
  await expect.poll(async () => (await imageById(request, _id)).tags).not.toContain("manual:cozy");
});

test("a score set in the viewer sticks", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto(viewerUrl(_id));
  const score = page.getByRole("radiogroup", { name: "Score" });
  await score.getByRole("radio", { name: "Set score 4" }).click();
  await expect(score.getByRole("radio", { name: "Set score 4" })).toBeChecked();
  // Shown before it is saved: a reload at once could cut the request off.
  await expect.poll(async () => (await imageById(request, _id)).score).toBe(4);

  await page.reload();
  await expect(page.getByRole("radiogroup", { name: "Score" }).getByRole("radio", { name: "Set score 4" })).toBeChecked();
  await expect.poll(async () => (await imageById(request, _id)).score).toBe(4);

  // From the keyboard: another number changes it, the same one clears it.
  await page.keyboard.press("2");
  await expect.poll(async () => (await imageById(request, _id)).score).toBe(2);
  await page.keyboard.press("2");
  await expect.poll(async () => (await imageById(request, _id)).score).toBe(0);
});

test("a score set lands on the image and stays, or fades when Settings says so, the details panel open or shut", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  const before = (await imageById(request, _id)).score ?? 0;
  try {
    await page.goto(viewerUrl(_id));
    await page.getByRole("button", { name: "Collapse panel" }).click();
    const mark = page.getByRole("status").filter({ hasText: /^Score \d of 5$/ });
    await page.keyboard.press("3");
    await expect(mark).toHaveText("Score 3 of 5");
    await expect.poll(async () => (await imageById(request, _id)).score).toBe(3);
    // Read out once, and it stays on the image, over a reload too.
    await expect(mark).toHaveCount(0);
    const corner = page.locator("[data-score-mark]");
    await expect(corner).toHaveText("3");
    await page.reload();
    await expect(corner).toHaveText("3");
    // The same key again takes it off with the score.
    await page.keyboard.press("3");
    await expect(corner).toHaveCount(0);

    await page.goto("/settings?section=image-view");
    await page.getByText("Briefly, when it's set", { exact: true }).click();
    await expect(page.getByRole("radio", { name: /^Briefly/ })).toBeChecked();
    await page.goto(viewerUrl(_id));
    await page.getByRole("button", { name: "Collapse panel" }).click();
    await page.keyboard.press("5");
    await expect(corner).toHaveText("5");
    await expect(corner).toHaveCount(0);
    // With the panel open, too.
    await page.getByRole("button", { name: "Show details" }).click();
    await page.keyboard.press("4");
    await expect(mark).toHaveText("Score 4 of 5");
    await expect.poll(async () => (await imageById(request, _id)).score).toBe(4);
    await expect(mark).toHaveCount(0);
  } finally {
    await request.post(`${API}/images/${encodeURIComponent(_id)}/score`, { data: { score: before } });
  }
});

test("the score sits on the image's own corner, clear of the filmstrip, the quarantine bar and the panel", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  const before = (await imageById(request, _id)).score ?? 0;
  const put = (what: string, data: object) => request.post(`${API}/images/${encodeURIComponent(_id)}/${what}`, { data });
  await put("score", { score: 4 });
  try {
    await page.goto(viewerUrl(_id));
    const mark = page.locator("[data-score-mark]");
    const image = page.getByRole("img", { name: "image", exact: true });
    /** How far the mark sits in from the image's right and bottom edges. */
    const gap = async () => {
      const [m, i] = [(await mark.boundingBox())!, (await image.boundingBox())!];
      return { right: Math.round(i.x + i.width - m.x - m.width), bottom: Math.round(i.y + i.height - m.y - m.height) };
    };
    await expect(page.getByRole("navigation", { name: "Filmstrip", exact: true })).toBeVisible();
    await expect.poll(gap).toEqual({ right: 16, bottom: 12 });

    // Quarantined, with no filmstrip to lift the bar: above the bar.
    await page.keyboard.press("f");
    await page.keyboard.press("x");
    const bar = page.getByRole("note").filter({ hasText: "Quarantined image" });
    await expect.poll(async () => {
      const [m, b] = [(await mark.boundingBox())!, (await bar.boundingBox())!];
      return m.y + m.height <= b.y;
    }).toBe(true);
    await bar.getByRole("button", { name: "Restore image" }).click();
    await expect(bar).toHaveCount(0);

    // On a tablet the panel slides over the stage: left of it.
    await page.setViewportSize({ width: 820, height: 1100 });
    const panel = page.getByRole("region", { name: "Image details" });
    await expect.poll(async () => {
      const [m, p, i] = [(await mark.boundingBox())!, (await panel.boundingBox())!, (await image.boundingBox())!];
      return m.x + m.width <= p.x && m.x >= i.x;
    }).toBe(true);
    await page.getByRole("button", { name: "Collapse panel" }).click();
    await expect.poll(gap).toEqual({ right: 16, bottom: 12 });

    // On a phone the resting sheet lifts the image, and the mark with it.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(gap).toEqual({ right: 16, bottom: 12 });
    await page.getByRole("button", { name: "Show details" }).click();
    await expect.poll(gap).toEqual({ right: 16, bottom: 12 });
  } finally {
    await put("score", { score: before });
  }
});

test("a path too long for two lines unfolds on a click", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto(viewerUrl(_id));
  const panel = page.getByRole("region", { name: "Image details" });
  await panel.getByRole("button", { name: "Collapse panel" }).waitFor();
  // A narrow panel stands in for a deep folder: the sandbox path wraps past two lines.
  await page.addStyleTag({ content: "aside[aria-label='Image details'] { width: 230px !important; }" });
  const path = panel.getByRole("button", { name: /frieren_31\.png$/ });
  await expect(path).toHaveAttribute("aria-expanded", "false");
  await path.click();
  await expect(path).toHaveAttribute("aria-expanded", "true");
  await path.click();
  await expect(path).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByRole("button", { name: "Copy path" })).toBeAttached();
});

test("arrow keys pressed back to back each take a step", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  const { _id: twoOn } = await imageByPath(request, "shinobu/shinobu_23.png");
  await page.goto(viewerUrl(_id));
  await expect(page.getByText("furina_41.png", { exact: true })).toBeVisible();

  // Both keys in one task, so the view cannot re-render between them: the
  // second steps from where the first went.
  const keys = (...names: string[]) =>
    page.evaluate((ks) => {
      for (const key of ks) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    }, names);
  await keys("ArrowRight", "ArrowLeft");
  await expect(page.getByText("furina_41.png", { exact: true })).toBeVisible();
  await expect.poll(() => page.url()).toContain(viewerUrl(_id));
  await keys("ArrowRight", "ArrowRight");
  await expect(page.getByText("shinobu_23.png", { exact: true })).toBeVisible();
  await expect.poll(() => page.url()).toContain(viewerUrl(twoOn));
});

test("a key pressed right after a step goes to the image stepped to", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  const { _id: next } = await imageByPath(request, "furina/furina_63.png");
  const { _id: twoOn } = await imageByPath(request, "shinobu/shinobu_23.png");
  const scores = () => Promise.all([_id, next, twoOn].map(async (id) => (await imageById(request, id)).score ?? 0));
  const before = await scores();
  const set = (id: string, score: number) => request.post(`${API}/images/${encodeURIComponent(id)}/score`, { data: { score } });
  for (const id of [_id, next, twoOn]) await set(id, 0);
  // In one task, so nothing can redraw between them.
  const keys = (...names: string[]) =>
    page.evaluate((ks) => {
      for (const key of ks) document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    }, names);
  try {
    await page.goto(viewerUrl(_id));
    await expect(page.getByText("furina_41.png", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
    await keys("ArrowRight", "3", "ArrowRight", "4", "ArrowLeft");
    await expect.poll(scores).toEqual([0, 3, 4]);
    await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();

    // Ctrl+Z here too, one step per press.
    await page.keyboard.press("Control+z");
    await expect(page.getByText("Undone: shinobu_23.png back to no score")).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect.poll(scores).toEqual([0, 0, 0]);

    // Also while the next image is still loading and the one before on screen.
    await page.route(`**/images/${encodeURIComponent(next)}/file*`, async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.goto(viewerUrl(_id));
    await expect(page.getByText("furina_41.png", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("5");
    await expect.poll(scores).toEqual([0, 5, 0]);
  } finally {
    for (const [i, id] of [_id, next, twoOn].entries()) await set(id, before[i]);
  }
});

test("arrow keys step through the feed, also past a quarantined image", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_63.png");
  const { _id: first } = await imageByPath(request, "furina/furina_41.png");
  try {
    await page.goto(viewerUrl(_id));
    await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
    // Its place in the feed is found: a page read after the quarantine leaves it out.
    await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
    await page.keyboard.press("x");
    await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
    // The toast names the image, so a keypress can't quarantine the wrong one unseen.
    await expect(page.getByText("Quarantined furina_63.png")).toBeVisible();
    // The stage says so too, for this image only.
    const mark = page.getByRole("note").filter({ hasText: "Quarantined image" });
    await expect(mark).toBeVisible();

    // Newest first: furina_41, furina_63, shinobu_23. It keeps its place
    // while the viewer is open.
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("shinobu_23.png", { exact: true })).toBeVisible();
    await expect(mark).toBeHidden();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
    await expect(mark).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("furina_41.png", { exact: true })).toBeVisible();
    await expect.poll(() => page.url()).toContain(viewerUrl(first));

    // The bar's own Restore takes it out of quarantine.
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
    await mark.getByRole("button", { name: "Restore image" }).click();
    await expect(mark).toBeHidden();
    await expect(page.getByRole("button", { name: "Quarantine", exact: true })).toBeVisible();
  } finally {
    await request.post(`${API}/images/${encodeURIComponent(_id)}/quarantine`, { data: { quarantined: false } });
  }
});

test.describe("at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  // The sheet slides between stops: measure it once it has come to rest.
  const settledBox = async (loc: Locator) => {
    let last = "";
    await expect
      .poll(async () => {
        const box = await loc.boundingBox();
        const now = JSON.stringify(box);
        const still = box !== null && now === last;
        last = now;
        return still;
      })
      .toBe(true);
    return (await loc.boundingBox())!;
  };

  test("a tap on a metadata value copies it, over plain http too", async ({ page, request }) => {
    // A plain http address has no clipboard API: note what a copy takes.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
      document.addEventListener("copy", () => {
        const box = document.activeElement as HTMLTextAreaElement;
        document.documentElement.dataset.copied = box.value.slice(box.selectionStart, box.selectionEnd);
      });
    });
    const { _id } = await imageByPath(request, "furina/furina_41.png");
    const { gen } = await imageById(request, _id);
    await page.goto(viewerUrl(_id));
    await page.getByRole("button", { name: "Show details" }).click();
    await page.getByRole("button", { name: "Raise details" }).click();
    await page.getByRole("button", { name: `Seed ${gen!.seed}` }).tap();
    await expect(page.getByRole("tooltip")).toContainText("Copied");
    await expect(page.locator("html")).toHaveAttribute("data-copied", String(gen!.seed));
    await page.screenshot({ path: test.info().outputPath("copied.png") });
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("finding a tag raises the details sheet, so the tag found is on the screen", async ({ page, request }) => {
    const { _id } = await imageByPath(request, "furina/furina_41.png");
    await page.goto(viewerUrl(_id));
    await page.getByRole("button", { name: "Show details" }).click();
    await page.getByRole("tab", { name: /^Tags/ }).click();
    await page.getByRole("button", { name: "Find a tag" }).click();
    await expect(page.getByRole("button", { name: "Lower details" })).toBeVisible();
    const find = page.getByRole("textbox", { name: "Find a tag" });
    await expect(find).toBeFocused();
    await find.fill("e");
    await find.press("ArrowUp");
    await expect(page.locator("[data-tag-current]")).toBeInViewport({ ratio: 1 });
  });

  test("the details sheet drags up to read and down to close", async ({ page, request }) => {
    const { _id } = await imageByPath(request, "furina/furina_41.png");
    await page.goto(viewerUrl(_id));
    // A phone opens on the image; the sheet comes up to its peek.
    await page.getByRole("button", { name: "Show details" }).click();
    const details = page.getByRole("region", { name: "Image details" });
    await expect(details.getByText("furina_41.png", { exact: true })).toBeInViewport();

    // Dragging its grip up opens it fully.
    const grip = page.getByRole("button", { name: "Raise details" });
    const box = await settledBox(grip);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 40, { steps: 4 });
    await page.mouse.move(x, 40, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "Lower details" })).toBeVisible();

    // A tap on the grip lowers it back to the peek: a drag's click doesn't.
    await page.getByRole("button", { name: "Lower details" }).click();
    await expect(page.getByRole("button", { name: "Raise details" })).toBeVisible();

    // Dragged off the bottom, it closes and the stage offers it back.
    const peek = await settledBox(page.getByRole("button", { name: "Raise details" }));
    await page.mouse.move(x, peek.y + peek.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, peek.y + 40, { steps: 4 });
    await page.mouse.move(x, 840, { steps: 8 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Show details" }).click();
    await expect(page.getByRole("button", { name: "Raise details" })).toBeVisible();
  });
});

test.describe("a finger on the phone's image", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("going up brings the details, from the image or the filmstrip; sideways still steps and scrubs", async ({ page, request }) => {
    const { _id } = await imageByPath(request, "furina/furina_41.png");
    await page.goto(viewerUrl(_id));
    const strip = page.getByRole("navigation", { name: "Filmstrip", exact: true });
    const current = strip.locator('[aria-current="true"]');
    await expect(current).toHaveAccessibleName("furina_41.png");
    const client = await page.context().newCDPSession(page);
    const touch = (type: string, touchPoints: { x: number; y: number }[]) =>
      client.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints });
    const swipe = async (x: number, y: number, dx: number, dy: number, release = true) => {
      await touch("touchStart", [{ x, y }]);
      for (let i = 1; i <= 8; i++) await touch("touchMove", [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }]);
      if (release) await touch("touchEnd", []);
    };
    const sheet = page.locator("aside[aria-label='Image details']");
    const top = async () => (await sheet.boundingBox())!.y;
    const show = page.getByRole("button", { name: "Show details" });
    const raise = page.getByRole("button", { name: "Raise details" });

    // The sheet follows the finger, the strip still under it.
    await swipe(195, 600, 0, -280, false);
    await expect.poll(top).toBeLessThan(620);
    expect(await top()).toBeGreaterThan(560);
    await expect(strip).toBeVisible();
    await touch("touchEnd", []);
    await expect(show).toHaveCount(0);
    await expect(raise).toBeInViewport();
    await expect.poll(top).toBeCloseTo(844 * 0.55, -1);
    await expect(strip).toBeHidden();

    // Down again on the image puts it away, and the strip is back.
    await swipe(195, 200, 0, 420);
    await expect(show).toBeVisible();
    await expect(strip).toBeVisible();
    await expect(current).toHaveAccessibleName("furina_41.png");

    // From the filmstrip, drifting sideways: the sheet, not a scrub or a step.
    const row = (await strip.boundingBox())!;
    await swipe(195, row.y + 20, 60, -300);
    await expect(raise).toBeInViewport();
    await swipe(195, 200, 0, 420);
    await expect(show).toBeVisible();
    await expect(current).toHaveAccessibleName("furina_41.png");

    // Along the filmstrip, drifting up: a scrub (a tile is 44 px), no sheet.
    await swipe(240, row.y + 30, -44, -20);
    await expect(current).toHaveAccessibleName("furina_63.png");
    await expect(show).toBeVisible();
    // Across the image: a step back.
    await swipe(120, 400, 160, -30);
    await expect(current).toHaveAccessibleName("furina_41.png");
    await expect(show).toBeVisible();
  });
});

test("pointing at a character lights up their identity tags in the prompt and the tags", async ({ page, request }) => {
  const furina = "furina_(genshin_impact)";
  const made = await request.post(`${API}/tags/characters`, { data: { tag: furina, name: "Furina" } });
  expect([200, 409]).toContain(made.status());
  const recipe = `${API}/generate/recipes/${encodeURIComponent(furina)}`;
  expect((await request.put(recipe, { data: { added: ["heterochromia"] } })).ok()).toBeTruthy();
  try {
    const { _id } = await imageByPath(request, "furina/furina_41.png");
    await page.goto(viewerUrl(_id));
    // The avatar: the Tags tab links the same name to its tag page.
    const avatar = page.locator(`a[href="/characters/${furina}"]`);
    const generation = page.getByRole("tabpanel");
    await expect(generation.locator("mark", { hasText: "heterochromia" })).toHaveCount(0);
    await avatar.hover();
    await expect(generation.locator("mark", { hasText: "heterochromia" })).toBeVisible();
    await expect(generation.locator("mark", { hasText: /^furina \\\(genshin impact\\\)$/ })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(generation.locator("mark")).toHaveCount(0);

    await page.getByRole("tab", { name: /^Tags/ }).click();
    const tags = page.getByRole("tabpanel");
    const tiara = tags.getByRole("link", { name: "tiara", exact: true });
    // An earlier spec may have AI-tagged it, so tiara may start dimmed.
    const opacity = async () => Number(await tiara.evaluate((el) => getComputedStyle(el).opacity));
    await expect(tiara).toBeVisible();
    const before = await opacity();
    await avatar.hover();
    // The rest fade; an identity tag stays whole.
    await expect.poll(opacity).toBeLessThan(before);
    await expect(tags.getByRole("link", { name: "heterochromia", exact: true })).toHaveCSS("opacity", "1");
  } finally {
    await request.put(recipe, { data: { added: [] } });
  }
});

test("the filmstrip opens an image, scrubs by drag and wheel, and hides", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  await page.goto(viewerUrl(_id));
  const strip = page.getByRole("navigation", { name: "Filmstrip" });
  await expect(strip.locator('[aria-current="true"]')).toHaveAccessibleName("furina_41.png");

  // Newest first: furina_41, furina_63, shinobu_23.
  await strip.getByRole("button", { name: "furina_63.png" }).click();
  await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
  await expect(strip.locator('[aria-current="true"]')).toHaveAccessibleName("furina_63.png");

  // Dragging the strip left moves on through the feed.
  const box = (await strip.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 44, y, { steps: 8 });
  // Only the strip moves mid-drag; the image opens on release.
  await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(page.getByText("shinobu_23.png", { exact: true })).toBeVisible();

  // The wheel scrubs too: one tile back.
  await page.mouse.wheel(0, -88);
  await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();

  // F hides it, and the choice survives a reload; the corner button brings it back.
  await page.keyboard.press("f");
  await expect(strip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Show filmstrip" })).toBeVisible();
  await expect(strip).toHaveCount(0);
  await page.getByRole("button", { name: "Show filmstrip" }).click();
  await expect(strip).toBeVisible();
});

// The image view's code loads in a chunk of its own, a second after boot.
const viewChunk = /\/assets\/ImageView-[^/]+\.js$/;

test("an image opened while the view's code loads can be closed with Escape", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(viewChunk, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  await page.locator("[data-tile-index] img").first().click();
  await expect(page.getByRole("button", { name: "Back", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  release();
});

test("an image view whose code fails to load shows the error over the gallery", async ({ page }) => {
  await page.route(viewChunk, (route) => route.abort());
  await page.goto("/");
  await page.locator("[data-tile-index] img").first().click();
  // The first failure reloads the tab once (a rebuild may have renamed the
  // chunk); the second shows.
  await expect(page.getByText("Something went wrong")).toBeVisible();
  await expect(page.locator("[data-tile-index]").first()).toBeAttached();
  await page.unroute(viewChunk);
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Show details" }).or(page.getByRole("tab", { name: /^Tags/ }))).toBeVisible();
});

test("the tag part key leads the Tags tab and fades the other parts", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto(viewerUrl(_id));
  await page.getByRole("tab", { name: /^Tags/ }).click();
  const panel = page.getByRole("tabpanel");
  const look = panel.getByRole("button", { name: /^look/ });
  await expect(look).toHaveAttribute("aria-pressed", "false");
  // Above the tags, not under a long list of them.
  const keyTop = (await look.boundingBox())!.y;
  const lastTag = panel.getByRole("link").last();
  expect(keyTop).toBeLessThan((await lastTag.boundingBox())!.y);
  await look.click();
  await expect(look).toHaveAttribute("aria-pressed", "true");
  await look.click();
  await expect(look).toHaveAttribute("aria-pressed", "false");
});

test("/ finds a tag from any tab: the rest fade, the arrows step, Enter opens its page", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "frieren/frieren_31.png");
  await page.goto(viewerUrl(_id));
  await page.getByRole("tab", { name: "Generation" }).click();
  await page.keyboard.press("/");
  await expect(page.getByRole("tab", { name: /^Tags/ })).toHaveAttribute("aria-selected", "true");
  const find = page.getByRole("textbox", { name: "Find a tag" });
  await expect(find).toBeFocused();
  await page.keyboard.type("e");
  const panel = page.getByRole("tabpanel");
  const found = panel.locator("a[data-tag-hit]");
  const count = await found.count();
  expect(count).toBeGreaterThan(1);
  await expect(panel.getByRole("status").filter({ hasText: `1 of ${count}` })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(found.nth(1)).toHaveAttribute("data-tag-current", "");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(found.last()).toHaveAttribute("data-tag-current", "");
  await expect(found.last()).toBeInViewport();
  // Clear of the field floating at the list's foot.
  await expect(async () => {
    const at = (await found.last().boundingBox())!;
    const field = (await panel.getByRole("search").boundingBox())!;
    expect(at.y + at.height).toBeLessThan(field.y);
  }).toPass();

  // Nothing by that name; Escape closes it and leaves the image open.
  await find.fill("zzz");
  await expect(panel.getByText("No match")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(viewerUrl("").slice(0, -1)));

  // With the panel shut it opens; the next image doesn't open on the finder.
  await page.getByRole("button", { name: "Collapse panel" }).click();
  await page.keyboard.press("/");
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  await expect(page).not.toHaveURL(new RegExp(encodeURIComponent(_id)));
  await expect(page.getByRole("button", { name: "Find a tag" })).toBeVisible();
  await expect(find).toHaveCount(0);

  await page.goto(viewerUrl(_id));
  await expect(page.getByRole("button", { name: "Find a tag" })).toBeVisible();
  await page.keyboard.press("/");
  // At once: the r must land in the field, not open a random image.
  await page.keyboard.type("hair");
  const to = await found.first().getAttribute("href");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${to!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
});

test("what is typed after / never reaches the viewer's shortcuts", async ({ page, request }) => {
  const { _id } = await imageByPath(request, "furina/furina_41.png");
  const { _id: next } = await imageByPath(request, "furina/furina_63.png");
  // No letter may quarantine an image, whatever this finds.
  const writes: string[] = [];
  await page.route("**/quarantine", (route) => {
    writes.push(route.request().url());
    return route.abort();
  });
  const find = page.getByRole("textbox", { name: "Find a tag" });
  await page.goto(viewerUrl(_id));
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();

  // Open already, behind another tab.
  await page.keyboard.press("/");
  await page.keyboard.type("hair");
  await page.getByRole("tab", { name: "Generation" }).click();
  await page.keyboard.press("/");
  await page.keyboard.type("fox");
  await expect(find).toBeFocused();
  await expect(find).toHaveValue("fox");
  await page.keyboard.press("Escape");

  // Stepped to an image that is still loading: it opens there, with what was typed.
  await page.route(`**/images/${encodeURIComponent(next)}/file*`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeEnabled();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("/");
  await page.keyboard.type("fox");
  await expect(page.getByText("furina_63.png", { exact: true })).toBeVisible();
  await expect(find).toBeFocused();
  await expect(find).toHaveValue("fox");
  await page.keyboard.type("es");
  await expect(find).toHaveValue("foxes");

  // An image with no tags.
  await page.route(`**${API}/images/${encodeURIComponent(_id)}`, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), tags: [] } });
  });
  await page.goto(viewerUrl(_id));
  await expect(page.getByText("No tags yet.")).toBeAttached();
  await page.keyboard.press("/");
  await page.keyboard.type("fox");
  await expect(find).toHaveValue("fox");
  await expect(page.getByText("No match")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(_id)));
  expect(writes).toEqual([]);
});
