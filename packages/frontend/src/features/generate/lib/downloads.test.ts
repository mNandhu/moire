import { expect, test } from "vitest";
import { awaitedFiles, downloadText } from "./downloads";

const none = { checkpoints: [], loras: [], embeddings: [] };

test("only what was picked on CivitAI and isn't installed is waited for", () => {
  const draft = {
    checkpoint: "civitai_1_harbour.safetensors",
    loras: ["civitai_2_lamp.safetensors", "ink_wash.safetensors"],
    text: "embedding:civitai_3_soft, (embedding:civitai_3_soft:1.2), embedding:easynegative",
  };
  expect(awaitedFiles(draft, none)).toEqual([
    { kind: "checkpoint", name: "civitai_1_harbour.safetensors" },
    { kind: "lora", name: "civitai_2_lamp.safetensors" },
    { kind: "embedding", name: "civitai_3_soft" },
  ]);
  expect(awaitedFiles(draft, { checkpoints: ["SDXL/civitai_1_harbour.safetensors"], loras: ["civitai_2_lamp.safetensors"], embeddings: ["civitai_3_soft"] })).toEqual([]);
});

test("a download says how far it is, when ComfyUI does", () => {
  const MB = 1024 * 1024;
  expect(downloadText({ done: 31 * MB, total: 49 * MB })).toBe("31 of 49 MB");
  expect(downloadText({ done: 1.25 * 1024 * MB, total: 6.5 * 1024 * MB })).toBe("1.3 of 6.5 GB");
  expect(downloadText({ done: null, total: null })).toBe("Downloading");
});
