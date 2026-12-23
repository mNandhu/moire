import { describe, expect, it } from "vitest";
import { applyProposal, type Suggestion } from "@/features/generate/components/conversationLocks";
import { DEFAULT_FORM, toQueueBody, type GenerateForm } from "@/features/generate/lib/generateForm";
import fixture from "../../../../../backend/tests/fixtures/mirrored/prompt_edits.json";

// The server makes the same edits by itself in a run
// (services/generate/prompt_edit.py): the same change, the same queue body.
const form = { ...DEFAULT_FORM, ...fixture.form } as GenerateForm;
const body = (f: GenerateForm) => JSON.parse(JSON.stringify(toQueueBody(f, "builtin", [], undefined)));
type Case = { why: string; prompt: string; negative?: string; changes: Suggestion[]; result: string; negative_result?: string };

describe("prompt edits, as the server makes them", () => {
  it.each(fixture.cases as Case[])("$why", ({ prompt, negative = "", changes, result, negative_result = negative }) => {
    const after = applyProposal({ ...form, prompt, negative }, changes, []);
    expect([after.prompt, after.negative]).toEqual([result, negative_result]);
    const { positive, negative: parts, composer } = body(after);
    expect({ positive, negative: parts, composer }).toEqual({
      positive: fixture.body.positive.map((p) => (p.role === "prompt" ? { ...p, text: result } : p)),
      negative: fixture.body.negative.map((p) => (p.role === "prompt" ? { ...p, text: negative_result } : p)),
      composer: { ...fixture.body.composer, prompt: result, negative: negative_result },
    });
  });
});
