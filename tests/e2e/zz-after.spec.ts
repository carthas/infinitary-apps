import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { ONE_TASK_ROOM_WAIT } from "../../src/shared/placement";
import type { LaunchedApp } from "./launch";
import { MAC_ONLY_TAG } from "./tags";
import { resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { openRecord, recordCard } from "./rails";
import { heldCrewReport } from "./scenarios/heldCrewReport";
import {
  askForRead,
  expectState,
  launchShortOnMemory,
  PROJECT,
  seedGrokCrew,
} from "./shortOnMemory";
import { boardConfirm, boardEntry, boardMenu, boardTile } from "./taskBoard";
import { pressKey, pressWindowKey } from "./windowKeys";

// The Mac job keeps only this folder of a passing run.
const OUT = "playwright-report/alone/pictures";
const askForHeldTask = (app: LaunchedApp, name: string) =>
  askForRead(app, `${name} in ${PROJECT}`);
test("after", { tag: MAC_ONLY_TAG }, async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const app = await launchShortOnMemory(
    "infinitary-after-",
    "warning",
    [heldCrewReport],
    seedGrokCrew,
  );
  try {
    await resizeWindow(app.app, app.page, { width: 1440, height: 900 });
    const first = await askForHeldTask(app, "Check the monthly totals");
    await expectState(first, "started");
    const second = await askForHeldTask(app, "Tidy the import screen");
    await expectState(second, ONE_TASK_ROOM_WAIT.words);
    await pressWindowKey(app.app, "b", ["meta"]);
    await expect(boardTile(app.page, second.key)).toBeVisible();
    await pressKey(boardTile(app.page, second.key), "Space");
    await expect(boardMenu(app.page, second.key).menu).toBeVisible();
    await boardMenu(app.page, second.key).menu.evaluate((menu) =>
      Promise.all(
        menu.ownerDocument
          .getAnimations()
          .filter((motion) => motion.effect?.getComputedTiming().iterations !== Infinity)
          .map((motion) => motion.finished.catch(() => undefined)),
      ),
    );
    await regionShot(boardEntry(app.page), `${OUT}/board-menu-after.png`);
    await boardMenu(app.page, second.key).entry("start").click();
    await expect(boardConfirm(app.page, second.key).card).toBeVisible();
    await regionShot(boardEntry(app.page), `${OUT}/board-ask-after.png`);
    await app.page.keyboard.press("Escape");
    const id = (await second.detail()).id;
    await openRecord(app.page, second.key, id);
    await regionShot(recordCard(app.page), `${OUT}/record-after.png`);
    await recordCard(app.page).locator('[data-record-slot="next"] button').click();
    await regionShot(recordCard(app.page), `${OUT}/record-ask-after.png`);
    await resizeWindow(app.app, app.page, { width: 1640, height: 900 });
    await heroShot(app.app, app.page, {
      region: recordCard(app.page),
      name: "start-now-waits-for-room",
      dir: OUT,
    });
  } finally {
    await app.close();
  }
});
