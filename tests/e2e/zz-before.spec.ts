import { mkdirSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { MAC_ONLY_TAG } from "./tags";
import { resizeWindow } from "./layout";
import { regionShot } from "./pictures";
import { openRecord, recordCard } from "./rails";
import { HELD_CREW_PROMPT_MARKER, heldCrewReport } from "./scenarios/heldCrewReport";
import { type LaunchedApp } from "./launch";
import { askForRead, PROJECT, expectState, launchShortOnMemory, seedGrokCrew } from "./shortOnMemory";
import { boardMenu, boardTile, boardEntry } from "./taskBoard";
import { pressKey, pressWindowKey } from "./windowKeys";
import { ONE_TASK_ROOM_WAIT } from "../../src/shared/placement";
// The Mac job keeps only this folder of a passing run.
const OUT = "playwright-report/alone/pictures";
const askForHeldTask = (app: LaunchedApp, name: string) => askForRead(app, `${name}: ${HELD_CREW_PROMPT_MARKER} in ${PROJECT}`);
test("before", { tag: MAC_ONLY_TAG }, async () => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const app = await launchShortOnMemory("infinitary-before-", "warning", [heldCrewReport], seedGrokCrew);
  try {
    await resizeWindow(app.app, app.page, { width: 1440, height: 900 });
    const first = await askForHeldTask(app, "First");
    await expectState(first, "started");
    const second = await askForHeldTask(app, "Second");
    await expectState(second, ONE_TASK_ROOM_WAIT.words);
    await pressWindowKey(app.app, "b", ["meta"]);
    await expect(boardTile(app.page, second.key)).toBeVisible();
    await pressKey(boardTile(app.page, second.key), "Space");
    await expect(boardMenu(app.page, second.key).menu).toBeVisible();
    await regionShot(boardEntry(app.page), `${OUT}/board-menu-before.png`);
    await app.page.keyboard.press("Escape");
    const id = (await second.detail()).id;
    await openRecord(app.page, second.key, id);
    await regionShot(recordCard(app.page), `${OUT}/record-before.png`);
  } finally {
    await app.close();
  }
});
