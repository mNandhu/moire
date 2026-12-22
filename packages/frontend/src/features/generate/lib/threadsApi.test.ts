import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiJson = vi.fn();
vi.mock("@/lib/api", () => ({ api: vi.fn(), apiJson: (...a: unknown[]) => apiJson(...a), ApiError: class extends Error {} }));
const { deleteThreads, pendingDeletes } = await import("./threadsApi");

beforeEach(() => { apiJson.mockReset(); window.localStorage.clear(); });
afterEach(() => window.localStorage.clear());

describe("deleting conversations", () => {
  const A = "thread-key-aaaa", B = "thread-key-bbbb";

  it("tries a failed delete again with the next one", async () => {
    apiJson.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    await deleteThreads([A]);
    expect(pendingDeletes()).toEqual([A]);
    await deleteThreads([B, "../bad"]);
    expect(apiJson.mock.calls).toEqual([A, A, B].map(k => [`/api/v1/llm/conversations/${k}`, "DELETE"]));
    expect(pendingDeletes()).toEqual([]);
  });

  it("is noted before it is sent: a page closed meanwhile sends it on its next load", async () => {
    let noted: string[] = [];
    apiJson.mockImplementation(async () => { noted = pendingDeletes(); });
    await deleteThreads([A]);
    expect(noted).toEqual([A]);
  });

  it("does nothing with nothing to delete", async () => {
    await deleteThreads([undefined]);
    expect(apiJson).not.toHaveBeenCalled();
  });
});
