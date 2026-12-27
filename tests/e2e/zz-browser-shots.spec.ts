// Throwaway: the same pictures from the unchanged version and from this change, which has the push stand-ins.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import { claimedPort } from "../helpers/claimedPort";
import { openDevices } from "./deviceFixtures";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { pairTab } from "./pairedBrowser";
import { heroShotShowing, windowShot } from "./pictures";
import { setThemeViaSettings } from "./theme";

const AFTER = existsSync(join(process.cwd(), "tests/e2e/browserNotifications.ts"));
const WHEN = AFTER ? "after" : "before";
const SIZE = { width: 1280, height: 860 };

test("pictures", async ({ browserName: _ }, testInfo) => {
  test.setTimeout(480_000);
  const out = testInfo.outputPath("evidence");
  mkdirSync(out, { recursive: true });
  const both = async (page: Page, name: string, width = SIZE.width) => {
    for (const to of ["dark", "light"] as const) {
      await setThemeViaSettings(page, to);
      if (width !== SIZE.width) await page.setViewportSize({ ...SIZE, width });
      await page.locator('[data-device-add="browser"]').scrollIntoViewIfNeeded();
      await windowShot(page, join(out, `${name}-${to}-${WHEN}.png`));
      if (width !== SIZE.width) await page.setViewportSize(SIZE);
    }
  };
  const port = await claimedPort();
  const origin = `http://localhost:${port}`;
  const env: Record<string, string> = { INFINITARY_BROWSER_DOOR_PORT: String(port) };
  const helpers = AFTER
    ? {
        service: await (await import("../helpers/browserPushService")).startedPushService(),
        cards: await import("./scenarios/pushedCards"),
        ...(await import("./browserNotifications")),
      }
    : undefined;
  if (helpers) env.INFINITARY_BROWSER_PUSH_SERVICE = helpers.service.origin;
  const launched = await launchApp({
    withMockProvider: true,
    env,
    ...(helpers ? { scenarios: [helpers.cards.pushedCards()] } : {}),
  });
  const browser = await chromium.launch();
  const paired = async (context: BrowserContext) => {
    const tab = await context.newPage();
    await pairTab(launched.page, tab);
    await openDevices(tab);
    return tab;
  };
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, SIZE);

    const context = await browser.newContext({ viewport: SIZE });
    const stood = helpers?.service.browser();
    if (helpers && stood) await helpers.standInBrowserPush(context, stood.subscription);
    const beside = await context.newPage();
    const pushes = await helpers?.workerPushes(beside, origin);
    let tab = await paired(context);
    await expect(tab.locator("[data-browser-row]")).toHaveCount(1);
    // The door listens only once a browser is paired or a link is open.
    for (const [name, viewport] of [
      ["home-screen-phone", { width: 390, height: 844 }],
      ["home-screen", { width: 1000, height: 640 }],
    ] as const) {
      const phone = await browser.newContext({ viewport, deviceScaleFactor: 2 });
      await phone.addInitScript(() =>
        Object.defineProperty(navigator, "standalone", { value: true }),
      );
      const strange = await phone.newPage();
      for (const colorScheme of ["dark", "light"] as const) {
        await strange.emulateMedia({ colorScheme });
        await strange.goto(origin);
        await expect(strange.locator("body")).toContainText(/\w/);
        await strange.screenshot({ path: join(out, `${name}-${colorScheme}-${WHEN}.png`) });
        if (!helpers) continue;
        await strange.getByRole("textbox").fill("https://example.com/elsewhere");
        await strange.getByRole("button").press("Enter");
        await expect(strange.getByRole("alert")).toBeVisible();
        await strange.screenshot({ path: join(out, `${name}-refused-${colorScheme}-${WHEN}.png`) });
      }
      await phone.close();
    }

    await both(page, "app-off");
    await both(tab, "tab-off");
    if (!helpers || !stood || !pushes) return;

    await expect(tab.locator("[data-browser-notify=ask]")).toBeVisible();
    await heroShotShowing(
      tab,
      {
        region: tab.locator("[data-browser-notify=ask]"),
        anchors: [tab.locator("[data-browser-row]")],
        name: "browser-notifications",
        ready: () => tab.locator('[data-device-add="browser"]').scrollIntoViewIfNeeded(),
      },
      (to) => setThemeViaSettings(tab, to ?? "dark"),
    );
    for (const to of ["dark", "light"])
      await (await import("node:fs/promises")).copyFile(
        join("release-notes/pictures", `browser-notifications-${to}.webp`),
        join(out, `browser-notifications-${to}.webp`),
      );
    await both(tab, "tab-off-narrow", 760);
    await tab.locator("[data-browser-notify=ask]").getByRole("button").press("Enter");
    await expect(tab.locator("[data-browser-notifications=on]")).toBeVisible();

    // One card sent and shown, so the row has a time to say.
    await tab.close();
    await expect(page.locator("[data-browser-row]")).not.toContainText("Connected");
    await page.evaluate(
      (text) => window.infinitary.conversation.send(text),
      helpers.cards.pushedCardPrompt("Harbour choice"),
    );
    await expect.poll(() => helpers.service.posts.length, { timeout: 30_000 }).toBe(1);
    const [worker] = context.serviceWorkers();
    if (!worker) throw new Error("the page's worker is not running");
    await helpers.standInShown(worker);
    await pushes.deliver(stood.opened(helpers.service.posts[0]?.body ?? Buffer.alloc(0)));
    await expect(page.locator("[data-browser-notifications=on]")).toContainText(/\d/);
    await both(page, "app-on-shown");
    tab = await context.newPage();
    await tab.goto(origin);
    await openDevices(tab);
    await both(tab, "tab-on-shown");
    await context.close();

    for (const state of ["blocked", "failed"] as const) {
      const other = await browser.newContext({ viewport: SIZE });
      await other.addInitScript((wanted) => {
        const permission = wanted === "blocked" ? "denied" : "granted";
        Object.defineProperty(Notification, "permission", { get: () => permission });
        PushManager.prototype.getSubscription = async () => null;
        PushManager.prototype.subscribe = async () => {
          throw new DOMException("no push service", "AbortError");
        };
      }, state);
      await leaveSettings(page);
      const shown = await paired(other);
      await expect(shown.locator(`[data-browser-notify=${state}]`)).toBeVisible();
      await both(shown, `tab-${state}`);
      await other.close();
    }
  } finally {
    await browser.close();
    await launched.close();
    await helpers?.service.close();
  }
});
