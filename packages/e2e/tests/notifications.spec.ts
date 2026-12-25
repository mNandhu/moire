import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, libraries } from "./helpers";

const lastEvent = async (request: APIRequestContext): Promise<number> =>
  (await (await request.get(`${API}/background`)).json()).events.seq;

async function rescan(request: APIRequestContext) {
  const [lib] = await libraries(request);
  const res = await request.post(`${API}/libraries/${encodeURIComponent(lib._id)}/rescan`);
  expect(res.ok()).toBeTruthy();
}

/** The browser's notifications, faked: headless Chromium reports them denied
 * even once granted. What would show lands in `window.__shown`. */
async function fakeNotifications(page: Page) {
  await page.addInitScript(() => {
    const shown: { title: string; body?: string }[] = [];
    (window as unknown as { __shown: typeof shown }).__shown = shown;
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static async requestPermission() {
        FakeNotification.permission = "granted";
        return "granted" as const;
      }
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: { body?: string }) {
        shown.push({ title, body: opts?.body });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification, configurable: true });
  });
}

test("a rescan says when it has finished, and clicking it goes to the libraries", async ({ page, request }) => {
  // An image an earlier spec made may still be new to the library: read first.
  const before = await lastEvent(request);
  await rescan(request);
  await expect.poll(() => lastEvent(request), { timeout: 20_000 }).toBeGreaterThan(before);
  await page.goto("/libraries");
  await page.getByRole("button", { name: "Rescan" }).first().click();
  const toast = page.getByRole("status", { name: "Scan complete" });
  await expect(toast).toBeVisible({ timeout: 20_000 });
  await expect(toast).toContainText(": No new images found.");
  await toast.getByRole("button", { name: /^Scan complete/ }).click();
  await expect(page).toHaveURL(/\/libraries$/);
  await expect(toast).toHaveCount(0);
});

test("Settings turns the toast off: a finished scan then shows none", async ({ page, request }) => {
  await page.goto("/settings?section=appearance#notifications");
  const toasts = page.getByRole("switch", { name: "Notify when work finishes" });
  await expect(toasts).toHaveAttribute("aria-checked", "true");
  await toasts.click();
  await expect(toasts).toHaveAttribute("aria-checked", "false");

  const before = await lastEvent(request);
  await rescan(request);
  await expect.poll(() => lastEvent(request), { timeout: 20_000 }).toBeGreaterThan(before);
  // A poll later, still nothing.
  await page.waitForTimeout(2000);
  await expect(page.getByRole("status", { name: "Scan complete" })).toHaveCount(0);
});

test("with system notifications on, a scan finishing while the tab is hidden shows one", async ({ page, request }) => {
  await fakeNotifications(page);
  await page.goto("/settings?section=appearance#notifications");
  const system = page.getByRole("switch", { name: "System notifications" });
  await system.click();
  await expect(system).toHaveAttribute("aria-checked", "true");

  // The tab goes to the background: the poll keeps on for the notification.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { get: () => "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await rescan(request);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __shown: { title: string; body?: string }[] }).__shown), {
      timeout: 20_000,
    })
    .toEqual([{ title: "Scan complete", body: expect.stringMatching(/: No new images found\.$/) }]);
  await expect(page.getByRole("status", { name: "Scan complete" })).toHaveCount(0);
});
