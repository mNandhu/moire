import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import WelcomePage from "./WelcomePage";

// Setup's folder step: a path goes in the list only once it checks out, and
// Continue creates exactly the libraries in the list.

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
/** Models the server holds already: no switch for those on the AI step. */
let downloaded: { faces: boolean; outlines: boolean; likeness: boolean };
/** A path that fails once with a 500. */
let failOnce: string | null;

const source = (path: string, ok = true) => ({
  path,
  ok,
  error: ok ? null : "Not a directory or not reachable",
  subdir_count: 0,
  loose_image_count: 0,
  fell_back_to_root: false,
  candidates: ok
    ? [{ path, name: "output", source: path, image_count: 42, count_capped: false, hidden: false, status: "new", note: null, conflict_path: null }]
    : [],
});

beforeEach(() => {
  calls = [];
  downloaded = { faces: true, outlines: true, likeness: true };
  failOnce = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, method, body });
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (url.endsWith("/onboarding")) {
        return json({ status: "pending", data_dir: "/data", host: "pc", checkout: false });
      }
      if (url.endsWith("/version")) return json({ current: "1.2.3", update_available: false });
      if (url.endsWith("/libraries/discover")) {
        const p = (body as { paths: string[] }).paths[0];
        return json({ sources: [source(p, !p.includes("missing"))] });
      }
      if (url.endsWith("/libraries") && method === "POST") return json({ _id: "lib1", ...(body as object) });
      if (url.includes("/libraries/") && method === "DELETE") return json({ ok: true });
      if (url.endsWith("/generate/comfyui")) return json({ address: "" });
      if (failOnce && url.endsWith(failOnce)) {
        failOnce = null;
        return new Response(JSON.stringify({ detail: "Disk is full" }), { status: 500 });
      }
      const model = /\/ai\/(faces|outlines|likeness)(\/download)?$/.exec(url);
      if (model) {
        const has = downloaded[model[1] as keyof typeof downloaded];
        const status = model[2] ? "downloading" : has ? "done" : "idle";
        const download = { status, error: null, cancel_requested: false, done: null, total: null };
        return json({ model: "m", enabled: true, downloaded: has, download, pending: 0 });
      }
      return json([]);
    }),
  );
});

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <WelcomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const discoverCalls = () => calls.filter((c) => c.url.endsWith("/libraries/discover"));

async function addPath(path: string) {
  const input = screen.getByLabelText("Folder path");
  fireEvent.change(input, { target: { value: path } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

describe("WelcomePage setup", () => {
  it("opens setup from the landing page", async () => {
    renderPage();
    expect(await screen.findByText(/Version 1\.2\.3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up Moiré" }));
    expect(screen.getByRole("heading", { name: "Image folders" })).toBeTruthy();
    expect((screen.getByLabelText("Folder path") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Add a folder to continue" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps a relative path in the field without asking the server", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Moiré" }));
    await addPath("ComfyUI\\output");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/full path/));
    expect((screen.getByLabelText("Folder path") as HTMLInputElement).value).toBe("ComfyUI\\output");
    expect(discoverCalls()).toHaveLength(0);
  });

  it("keeps an unreachable folder out of the list", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Moiré" }));
    await addPath("D:\\missing");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/can't open/));
    expect(screen.queryByRole("button", { name: "Remove D:\\missing" })).toBeNull();
  });

  it("lists a good folder and creates its library on Continue", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Moiré" }));
    await addPath('"C:\\ComfyUI\\output"');
    expect(await screen.findByText("42 images")).toBeTruthy();
    expect((screen.getByLabelText("Folder path") as HTMLInputElement).value).toBe("");

    // The same folder again is refused before any request.
    await addPath("c:/comfyui/output/");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringMatching(/already in the list/));
    expect(discoverCalls()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "ComfyUI" })).toBeTruthy();
    const posts = calls.filter((c) => c.url.endsWith("/libraries") && c.method === "POST");
    expect(posts.map((c) => c.body)).toEqual([{ path: "C:\\ComfyUI\\output", name: "output" }]);

    // Back and Continue again doesn't create it twice.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "ComfyUI" });
    await waitFor(() =>
      expect(calls.filter((c) => c.url.endsWith("/libraries") && c.method === "POST")).toHaveLength(1),
    );
  });

  it("syncs the libraries when the step list leaves the folders step", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Moiré" }));
    await addPath("C:\\ComfyUI\\output");
    await screen.findByText("42 images");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "ComfyUI" });

    // Back to folders through the list, remove the folder, then jump ahead
    // through the list instead of Continue.
    fireEvent.click(screen.getByRole("button", { name: /Image folders/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove C:\\ComfyUI\\output" }));
    await addPath("D:\\renders");
    await screen.findByText("42 images");
    fireEvent.click(screen.getByRole("button", { name: /ComfyUI/ }));
    await screen.findByRole("heading", { name: "ComfyUI" });

    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/api/v1/libraries/lib1"]);
    const posted = calls.filter((c) => c.url.endsWith("/libraries") && c.method === "POST").map((c) => c.body);
    expect(posted).toEqual([
      { path: "C:\\ComfyUI\\output", name: "output" },
      { path: "D:\\renders", name: "output" },
    ]);
  });

  /** The AI step, past a folder and ComfyUI. */
  async function openAiStep(civitai = false) {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Moiré" }));
    await addPath("C:\\ComfyUI\\output");
    await screen.findByText("42 images");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "ComfyUI" });
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await screen.findByRole("heading", { name: "CivitAI" });
    if (civitai) fireEvent.click(screen.getByRole("switch", { name: /Browse CivitAI/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "AI tagging" });
  }
  const outlinesSwitch = () => screen.queryByRole("switch", { name: /Lift AI insights off the picture/ });
  const sent = (part: string) => calls.filter((c) => c.method !== "GET" && c.url.includes(part));

  it("offers the outline model, off, and downloads it only when switched on", async () => {
    downloaded.outlines = false;
    await openAiStep();
    const row = await screen.findByRole("switch", { name: /Lift AI insights off the picture/ });
    expect(row.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(row);
    expect(row.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Open Moiré" }));
    await waitFor(() => expect(sent("/ai/outlines/download")).toHaveLength(1));
    expect(sent("/ai/settings").map((c) => c.body)).toEqual([{ insight_outlines: true }]);
    expect(sent("/ai/faces")).toHaveLength(0);
  });

  it("downloads the likeness model only when switched on", async () => {
    downloaded.likeness = false;
    await openAiStep();
    const row = await screen.findByRole("switch", { name: /Compare characters in experiments/ });
    expect(row.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "Open Moiré" }));
    await waitFor(() => expect(sent("/ai/likeness/download")).toHaveLength(1));
    expect(sent("/ai/settings").map((c) => c.body)).toEqual([{ character_likeness: true }]);
    expect(sent("/ai/outlines")).toHaveLength(0);
  });

  it("leaves the outline model alone when its switch stays off", async () => {
    downloaded.outlines = false;
    await openAiStep();
    await screen.findByRole("switch", { name: /Lift AI insights off the picture/ });
    fireEvent.click(screen.getByRole("button", { name: "Open Moiré" }));
    await waitFor(() => expect(sent("/onboarding")).not.toHaveLength(0));
    expect(sent("/ai/")).toHaveLength(0);
  });

  it("turns CivitAI on only when its switch is", async () => {
    await openAiStep(true);
    fireEvent.click(screen.getByRole("button", { name: "Open Moiré" }));
    await waitFor(() => expect(sent("/civitai").map((c) => c.body)).toEqual([{ enabled: true }]));
  });

  it("hides the switches for models that are there", async () => {
    await openAiStep();
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/ai/outlines"))).toBe(true));
    expect(outlinesSwitch()).toBeNull();
    expect(screen.queryByRole("switch", { name: /Crop character avatars/ })).toBeNull();
  });

  it("says a download that couldn't start, and a retry redoes only that", async () => {
    downloaded = { faces: false, outlines: false, likeness: true };
    failOnce = "/ai/outlines/download";
    await openAiStep();
    fireEvent.click(await screen.findByRole("switch", { name: /Crop character avatars/ }));
    fireEvent.click(await screen.findByRole("switch", { name: /Lift AI insights off the picture/ }));
    fireEvent.click(screen.getByRole("button", { name: "Open Moiré" }));
    expect(await screen.findByText(/The outline model couldn't start downloading/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(sent("/ai/outlines/download")).toHaveLength(2));
    expect(sent("/ai/faces/download")).toHaveLength(1);
  });
});
