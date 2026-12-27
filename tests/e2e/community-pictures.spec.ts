import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { panelAddedLine } from "../../src/core/personal/panelLines";
import { panelConsentTitle } from "../../src/core/plugins/consentWords";
import { runbookAddedLine, runbookConsentTitle } from "../../src/core/runbooks/words";
import type { Listing } from "../../src/shared/listings";
import { scratchDir } from "../helpers/scratchDirs";
import { STUB_LOGIN, seedGitHubSignIn } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { minimumWindowSize, resizeWindow } from "./layout";
import { AUTHOR, authorRepository, listing, standInIndex } from "./listedItems";
import { seedPersonalWorkspace } from "./personalFixtures";
import { heroShot, themed, windowShot } from "./pictures";
import { feedLine } from "./rails";
import { shareItem } from "./scenarios/shareItem";
import { startShareForge } from "./shareForge";
import { shownCard } from "./stack";
import { focusOn, pressKey, runFromSearch } from "./windowKeys";

// A tree that has the tabs is the changed one.
const after = existsSync("src/renderer/src/settings/communityTabs.ts");
const NOTES = "Standup notes";

test("pictures of Community", async () => {
  test.setTimeout(600_000);
  const out = test.info().outputPath("evidence");
  mkdirSync(out, { recursive: true });
  const userDataDir = scratchDir("infinitary-pictures-");
  const workspace = seedPersonalWorkspace(userDataDir, "tests/fixtures/personal-skills/tokyo-clock", "desk-clock");
  const manifest = join(workspace, "desk-clock", "manifest.json");
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")), title: "Desk clock" }));
  const book = (id: string, name: string, description: string) => {
    const dir = join(workspace, "runbooks", id);
    mkdirSync(dir, { recursive: true });
    cpSync("tests/fixtures/panel-cards/reading-list", join(dir, "reading"), { recursive: true });
    writeFileSync(join(dir, "runbook.json"), JSON.stringify({ id, name, description, author: "You", version: "1.0.0", panels: ["reading"] }));
  };
  book("reading-desk", "Reading desk", "Keeps a reading list beside your work.");
  book("trip-planner", "Trip planner", "Plans a trip and keeps its bookings in one place.");
  book("weekly-review", "Weekly review", "Looks back over the week and plans the next one.");
  seedGitHubSignIn(userDataDir);

  const repo = authorRepository();
  for (const file of ["tokyo-clock/manifest.json", "standup-notes/runbook.json"]) {
    const at = join(repo.local, file);
    writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, "utf8")), version: "1.1.0" }));
  }
  const second = repo.commit("Second version");
  const v = (version: string, commit: string) => ({ version, commit, listedOn: "2026-12-24" });
  const mine = (id: string, kind: Listing["kind"], name: string, description: string, more: Partial<Listing> = {}) =>
    listing({ id, kind, name, description, author: STUB_LOGIN, repository: `https://github.com/${STUB_LOGIN}/${id}`, folder: undefined, versions: [v("1.0.0", "a".repeat(40))], ...more });
  const all = (newer: boolean) => [
    listing({ id: "standup-notes", kind: "runbook", name: NOTES, description: "Gathers what each task did yesterday into one morning note.", versions: [v("1.0.0", repo.listed), ...(newer ? [v("1.1.0", second)] : [])] }),
    listing({ id: "receipt-filer", kind: "runbook", name: "Receipt filer", description: "Files the receipts in your mail by month and shop.", versions: [v("1.2.0", repo.listed)] }),
    mine("reading-desk", "runbook", "Reading desk", "Keeps a reading list beside your work."),
    mine("weekly-review", "runbook", "Weekly review", "Looks back over the week and plans the next one.", { withdrawn: { reason: "author" } }),
    listing({ id: "tokyo-clock", kind: "panel", versions: [v("1.0.0", repo.listed), ...(newer ? [v("1.1.0", second)] : [])] }),
    mine("desk-clock", "panel", "Desk clock", "The time in Tokyo on your desk."),
  ];
  const index = await standInIndex([]);
  const forge = await startShareForge(scratchDir("infinitary-pictures-forge-"));
  const at = await launchApp({
    withMockProvider: true,
    scenarios: [shareItem],
    userDataDir,
    env: { ...forge.env, ...SHORT_TICK, INFINITARY_LISTINGS_URL: index.url },
    prepareHome: (home) =>
      writeFileSync(
        join(home, ".gitconfig"),
        `[user]\n\tname = Example\n\temail = example@example.invalid\n[commit]\n\tgpgsign = false\n` +
          [...forge.owners, { origin: repo.address, local: repo.local }].map((r) => `[url "${r.local}"]\n\tinsteadOf = ${r.origin}\n`).join(""),
      ),
  });
  const { app, page } = at;
  const failed: string[] = [];
  const reread = () => page.evaluate(() => window.infinitary.listings.get(true));
  const shot = async (name: string) => {
    for (const theme of ["dark", "light"] as const) {
      await themed(app, page, theme);
      await page.waitForTimeout(400);
      await windowShot(page, join(out, `${name}-${theme}.png`));
    }
    await themed(app, page);
  };
  const community = async () => {
    // The page reads the list again only when it opens again.
    await runFromSearch(app, page, "settings.usage");
    await runFromSearch(app, page, "settings.community");
    await expect(page.locator("[data-community-find]")).toBeVisible();
  };
  const tab = (id: string) => page.locator(`[data-community-tab="${id}"]`);
  try {
    await resizeWindow(app, page, { width: 1440, height: 900 });
    await community();
    await expect(page.locator('[data-setting="community-runbooks"]')).toBeVisible();
    await shot("1-empty-find");
    if (after) {
      await tab("added").click();
      await shot("1-empty-added");
      await tab("find").click();
    }
    index.serve(all(false));
    await reread();
    for (const [id, card, line] of [
      ["standup-notes", runbookConsentTitle(NOTES), runbookAddedLine(NOTES, AUTHOR)],
      ["tokyo-clock", panelConsentTitle("Tokyo", AUTHOR), panelAddedLine("Tokyo", AUTHOR)],
    ] as const) {
      await community();
      await page.locator(`[data-shared-item="${id}"]`).getByRole("button").last().click();
      await expect(shownCard(page, card)).toBeVisible({ timeout: 30_000 });
      await pressKey(page.getByRole("button", { name: "Add it", exact: true }), "Enter");
      await expect(feedLine(page, line)).toBeVisible({ timeout: 30_000 });
    }
    index.serve(all(true));
    await reread();
    await community();
    await expect(page.locator('[data-shared-item="desk-clock"]')).toBeAttached();
    await shot("2-find");
    const receipt = page.locator('[data-shared-item="receipt-filer"]');
    await receipt.locator("button[aria-expanded]").click();
    await page.waitForTimeout(1500);
    await receipt.scrollIntoViewIfNeeded();
    await shot("3-opened-item");
    await page.keyboard.press("Escape");
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
      } catch (error) {
        failed.push(`${name}: ${String(error).slice(0, 1500)}`);
        await windowShot(page, join(out, `FAILED-${name}.png`)).catch(() => {});
      }
    };
    if (!after) {
      await step("links", async () => {
        await page.locator('[data-setting="community-github"]').scrollIntoViewIfNeeded();
        await shot("4-links");
      });
    } else {
      await step("added", async () => {
        await tab("added").click();
        await shot("5-added");
      });
      await step("links", async () => {
        await tab("links").click();
        await shot("4-links");
      });
      await step("mine", async () => {
        await tab("mine").click();
        await expect(page.locator('[data-setting="community-mine-panel-desk-clock"]')).toBeVisible();
        const trip = page.locator('[data-setting="community-mine-runbook-trip-planner"]');
        await trip.getByRole("button").first().click();
        await expect(trip.locator('[data-mine-open="share"]')).toBeVisible();
        await shot("6-mine");
      });
      await step("hero", async () => {
        await heroShot(app, page, {
          region: page.locator('[data-community-panel="mine"]'),
          anchors: [tab("find")],
          name: "community-tabs",
          dir: out,
        });
      });
      await step("narrow", async () => {
        await resizeWindow(app, page, await minimumWindowSize(app));
        await shot("7-mine-narrow");
        await tab("links").click();
        await focusOn(tab("links"));
        await shot("7-links-narrow");
        await tab("mine").click();
      });
      await step("rtl", async () => {
        await page.evaluate(() => {
          document.documentElement.dir = "rtl";
        });
        await shot("8-mine-rtl");
      });
    }
    expect(failed).toEqual([]);
  } finally {
    await at.close();
    await forge.close();
    await index.close();
  }
});

