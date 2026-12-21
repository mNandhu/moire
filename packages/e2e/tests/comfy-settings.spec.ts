import { expect, test } from "@playwright/test";
import { API } from "./helpers";

// The ComfyUI section's folder fields: saving one keeps what is typed in the
// other, and a saved field shows what the server stored, even when that is
// the value it already had (a trailing slash cleaned off). The settings are
// answered here, so the sandbox's real folders stay as the Generate specs
// set them.
test("saving one ComfyUI folder keeps the other's typing and shows what was stored", async ({ page, request }) => {
  const current = await (await request.get(`${API}/generate/comfyui`)).json();
  await page.route(`**${API}/generate/comfyui`, async (route) => {
    const req = route.request();
    if (req.method() === "PUT") {
      const patch = req.postDataJSON();
      if (typeof patch.output_root === "string") current.output_root = patch.output_root.replace(/\/+$/, "");
    } else if (req.method() !== "GET") {
      return route.fallback();
    }
    await route.fulfill({ json: current });
  });

  await page.goto("/settings?section=comfyui");
  const folder = page.getByRole("textbox", { name: "Output folder" });
  const root = page.getByRole("textbox", { name: "ComfyUI saves to" });
  const rootSave = root.locator("xpath=following-sibling::button[1]");
  const saveRoot = async (value: string) => {
    await root.fill(value);
    const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `${API}/generate/comfyui`);
    await rootSave.click();
    await saved;
  };

  await folder.fill("/typed/not/saved");
  await saveRoot("/srv/comfy-out");
  await expect(root).toHaveValue("/srv/comfy-out");
  await expect(folder).toHaveValue("/typed/not/saved");

  // Stored as it already was: the box still takes the stored spelling.
  await saveRoot("/srv/comfy-out/");
  await expect(root).toHaveValue("/srv/comfy-out");
  await expect(rootSave).toBeDisabled();
  await expect(folder).toHaveValue("/typed/not/saved");
});

// Typed before the stored settings arrive, a value would be overwritten by
// them: the section takes no input until they have.
test("the ComfyUI section takes no typing until its settings load", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(`**${API}/generate/comfyui`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await held;
    await route.fallback();
  });

  await page.goto("/settings?section=comfyui");
  const folder = page.getByRole("textbox", { name: "Output folder" });
  await expect(folder).toBeDisabled();
  await expect(page.getByLabel("Address", { exact: true })).toBeDisabled();

  release();
  await expect(folder).toBeEnabled();
  await expect(page.getByLabel("Address", { exact: true })).not.toHaveValue("");
});

// The Images default is a device preference: a fresh Generate draft starts
// with it. (Per request is the server's setting; not changed here.)
test("the Images default in Settings is what a new Generate draft starts with", async ({ page }) => {
  await page.goto("/settings?section=comfyui");
  await page.evaluate(() => localStorage.removeItem("moire.generate.draft"));
  const images = page.getByRole("spinbutton", { name: "Images" });
  await images.fill("7");
  await images.blur();
  await page.goto("/generate");
  await expect(page.getByRole("spinbutton", { name: /^(Images|Runs)$/ })).toHaveValue("7");
  await page.evaluate(() => localStorage.removeItem("moire.generate.defaultCount"));
});
