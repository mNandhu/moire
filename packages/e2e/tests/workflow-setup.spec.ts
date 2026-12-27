import { expect, test } from "@playwright/test";
import { API } from "./helpers";

// The setup page's test run: on the workflow's own checkpoint unless another
// is picked. The model list and the test are answered here: the fake
// ComfyUI doesn't list the workflow's own.
test("a workflow's test run starts on its own checkpoint and takes a picked one", async ({ page, request }) => {
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const created = await request.post(`${API}/generate/generators`, {
    data: {
      name: "Own checkpoint",
      source: {
        filename: "own.json",
        graph: {
          "1": node("CheckpointLoaderSimple", { ckpt_name: "own_model.safetensors" }),
          "2": node("CLIPTextEncode", { text: "1girl", clip: ["1", 1] }),
          "3": node("CLIPTextEncode", { text: "lowres", clip: ["1", 1] }),
          "4": node("EmptyLatentImage", { width: 832, height: 1216, batch_size: 1 }),
          "5": node("KSampler", {
            model: ["1", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0],
            seed: 1, steps: 20, cfg: 5, sampler_name: "euler", scheduler: "normal", denoise: 1,
          }),
          "6": node("VAEDecode", { samples: ["5", 0], vae: ["1", 2] }),
          "7": node("SaveImage", { images: ["6", 0], filename_prefix: "own" }),
        },
      },
      slots: { positive: ["2", "text"], negative: ["3", "text"], seeds: [["5", "seed"]], checkpoint: ["1", "ckpt_name"] },
      defaults: { base: "1girl", negative: "lowres" },
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { _id } = (await created.json()) as { _id: string };
  try {
    await page.route(`**${API}/generate/comfyui/models`, async (route) => {
      const models = await (await route.fetch()).json();
      await route.fulfill({ json: { ...models, checkpoints: ["a_first.safetensors", "own_model.safetensors"] } });
    });
    const sent: unknown[] = [];
    await page.route(`**${API}/generate/generators/${_id}/test`, async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { batch_id: 0 } });
    });

    await page.goto(`/generate/workflows/${_id}`);
    const picker = page.getByRole("button", { name: "Checkpoint", exact: true });
    const run = page.getByRole("button", { name: "Run test image" });
    await expect(picker).toContainText("own_model");
    await run.click();
    await expect.poll(() => sent).toEqual([{ checkpoint: "own_model.safetensors", downloads: [] }]);

    await picker.click();
    await page.getByRole("option", { name: "a_first" }).click();
    await expect(picker).toContainText("a_first");
    await run.click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toEqual({ checkpoint: "a_first.safetensors", downloads: [] });
  } finally {
    await request.delete(`${API}/generate/generators/${_id}`);
  }
});

// A workflow that runs elsewhere can't be followed: it counts as reading tag
// weights until the user says otherwise.
test("tag weights are on for a workflow that can't be followed, and can be switched off", async ({ page, request }) => {
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const created = await request.post(`${API}/generate/generators`, {
    data: {
      name: "Runs elsewhere",
      source: {
        filename: "remote.json",
        graph: {
          "1": node("PrimitiveString", { value: "1girl" }),
          "2": node("PrimitiveString", { value: "lowres" }),
          "3": node("RemoteRun", { prompt: ["1", 0], negative: ["2", 0], seed: 1 }),
          "4": node("SaveImage", { images: ["3", 0], filename_prefix: "remote" }),
        },
      },
      slots: { positive: ["1", "value"], negative: ["2", "value"], seeds: [["3", "seed"]] },
      defaults: { base: "1girl", negative: "lowres" },
    },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { _id } = (await created.json()) as { _id: string };
  const saved = async () =>
    ((await (await request.get(`${API}/generate/generators/${_id}`)).json()) as { slots: { reads_weights?: boolean } }).slots.reads_weights;
  try {
    await page.goto(`/generate/workflows/${_id}`);
    const weights = page.getByRole("checkbox", { name: "Reads (tag:1.2)" });
    await expect(weights).toBeChecked();
    await page.getByText("Reads (tag:1.2)").click();
    await expect(weights).not.toBeChecked();
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(saved).toBe(false);
    await page.reload();
    await expect(weights).not.toBeChecked();
  } finally {
    await request.delete(`${API}/generate/generators/${_id}`);
  }
});
