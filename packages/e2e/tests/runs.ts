import { expect, type APIRequestContext } from "@playwright/test";
import { API, COMFY_OUT, COMFY_PORT, FAKE_COMFY_RUN } from "./helpers";

export const RUNS = `${API}/generate/runs`;
export const FAKE_COMFY = `http://127.0.0.1:${COMFY_PORT}`;

/** The run specs can also run on their own after onboarding. */
export async function prepareRunWorkflow(request: APIRequestContext) {
  const comfy = `${API}/generate/comfyui`;
  const settings = await (await request.get(comfy)).json();
  expect(settings.address).toBe(FAKE_COMFY);
  if (settings.output_path !== COMFY_OUT || settings.output_root !== COMFY_OUT) {
    const saved = await request.put(comfy, { data: { output_path: COMFY_OUT, output_root: COMFY_OUT } });
    expect(saved.ok(), await saved.text()).toBe(true);
  }

  const builtin = `${API}/generate/generators/builtin`;
  if (!(await (await request.get(builtin)).json()).ready) {
    const test = await request.post(`${builtin}/test`, { data: {} });
    expect(test.ok(), await test.text()).toBe(true);
  }
  // The generator view can report ready as soon as the test image arrives,
  // before the engine's test gate has recorded it.
  await expect.poll(async () => (await request.post(`${RUNS}/plan`, { data: { body: {} } })).status(), { timeout: 60_000 }).toBe(200);
}

export async function resetRun(request: APIRequestContext) {
  const active = await (await request.get(`${RUNS}/active`)).json();
  if (active) {
    await request.post(`${RUNS}/${active.id}/stop`);
    await expect.poll(async () => (await request.get(`${RUNS}/active`)).json(), { timeout: 65_000 }).toBeNull();
  }
  await request.post(`${FAKE_COMFY}/fake/run?seconds=${FAKE_COMFY_RUN}`);
}

export async function batches(request: APIRequestContext) {
  const r = await (await request.get(`${API}/generate/batches?limit=200`)).json();
  return (r as unknown[]).length;
}
