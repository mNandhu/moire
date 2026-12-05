import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@/components/ui/Toasts";
import { ImageCharacters } from "./ImageCharacters";

const alice = {
  tag: "alice",
  aliases: [],
  count: 3,
  thumb_url: "/t.webp",
  thumb_image_id: "lib:other.png",
  name: null,
  series: null,
  color: null,
  focus: null,
  face: null,
  aspect: null,
};

describe("ImageCharacters › setting an avatar", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("frames the image in the crop dialog, then pins it with its framing", async () => {
    const posted: unknown[] = [];
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posted.push(JSON.parse(String(init.body)));
          return json({});
        }
        if (url.includes("/ai/faces/image/")) return json({ face: [0.5, 0.3, 0.2, 0.2], aspect: 1 });
        if (url.includes("thumb-url")) return json({ thumb_url: "/this.webp" });
        return json([alice]);
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <ImageCharacters imageId="lib:this.png" tags={["alice"]} />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Use as alice's avatar" }));
    const dialog = await screen.findByRole("dialog", { name: "Avatar for alice" });
    // Opens on the face found in this image.
    await screen.findByRole("group", { name: "Avatar crop" });
    const use = await screen.findByRole("button", { name: "Use as avatar" });
    await waitFor(() => expect(use).toBeEnabled());
    fireEvent.click(use);

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(posted).toEqual([{ image_id: "lib:this.png", focus: [0.5, 0.3, 0.5] }]);
    expect(await screen.findByText("Avatar set for alice")).toBeInTheDocument();
  });
});
