import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ModelProfiles } from "../lib/generate";
import { FOLLOWED, replaceDraft } from "../lib/generateDraft";
import { DEFAULT_FORM, type GenerateForm } from "../lib/generateForm";
import type { Book } from "../lib/baseModels";
import { useFollowDefaults } from "./useModelBook";

const book = (steps: number, own: Book["own"] = { steps: 20 }): Book => ({
  profiles: { bases: [], loras: [], checkpoints: [{ name: "fox.safetensors", base: null, set: false, defaults: { steps } }] } as unknown as ModelProfiles,
  presets: [],
  own,
});
const form = { ...DEFAULT_FORM, checkpoint: "fox.safetensors", sampling: { steps: 28 } } as GenerateForm;

/** The form after opening Generate on it. */
function open(f: GenerateForm, ...books: Book[]) {
  let now = f;
  const set = vi.fn((change: (f: GenerateForm) => GenerateForm) => { now = change(now); });
  const { rerender } = renderHook((b: Book) => useFollowDefaults(f.checkpoint, b, set), { initialProps: books[0] });
  for (const b of books.slice(1)) rerender(b);
  return now.sampling;
}

beforeEach(() => localStorage.clear());

it("brings the draft along with defaults edited since it was last open", () => {
  open(form, book(28));
  expect(open(form, book(35))).toEqual({ steps: 35 });
});

it("waits for the workflow before it counts them as followed", () => {
  open(form, book(28));
  expect(open(form, { ...book(35), own: undefined }, book(35))).toEqual({ steps: 35 });
});

it("leaves a remix and a draft put in its place as they are", () => {
  open(form, book(28));
  expect(open({ ...form, remix: { image: "L:a.png", seed: 1 } }, book(35))).toEqual({ steps: 28 });
  localStorage.clear();
  open(form, book(28));
  replaceDraft(form, false);
  expect(localStorage.getItem(FOLLOWED)).toBeNull();
  expect(open(form, book(35))).toEqual({ steps: 28 });
});
