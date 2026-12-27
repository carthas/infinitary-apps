import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { crewmate, grokModels, puppet, say, seedGrok, xaiStandIn } from "./videoProof";

let app: LaunchedApp | undefined;
let stop: (() => Promise<void>) | undefined;
test.afterEach(async () => {
  await app?.close();
  await stop?.();
});

test("collect-later: ten real minutes, then the same video with no new request", async () => {
  test.setTimeout(900_000);
  const xai = await xaiStandIn();
  stop = xai.stop;
  const userDataDir = scratchDir("infinitary-video-proof-wait-");
  seedGrok(userDataDir);
  const a = puppet("first proof crew");
  app = await launchApp({ userDataDir, withMockProvider: true, modelsJson: grokModels, scenarios: [a.scenario], env: { INFINITARY_GROK_VIDEO_URL: xai.video, INFINITARY_GROK_USAGE_URL: xai.meter } });
  await crewmate(app.page, "Boat first proof crew");
  await expect.poll(() => a.offered(), { timeout: 90_000 }).toBe(true);
  a.start({ prompt: "A paper boat", path: "boat.mp4" });
  await expect.poll(() => xai.posts.length, { timeout: 60_000 }).toBe(1);
  const began = Date.now();
  const waited = await a.answer(720_000);
  say(`collect-later after ${Math.round((Date.now() - began) / 1000)} seconds`, waited);
  expect(waited).toContain('call again with request "req-1"');
  // The video ends and takes the allowance under 10% as it does.
  xai.at.usedOnceDone = 95;
  xai.at.state = "done";
  a.start({ prompt: "Another boat", path: "other.mp4" });
  const named = await a.answer();
  say(`collect-later a new video is asked, requests at xAI ${xai.posts.length}`, named);
  expect(named).toContain('request "req-1"');
  a.start({ prompt: "Another boat", path: "other.mp4" });
  const low = await a.answer();
  say(`leave-rule the ended video took the allowance to 5%, requests at xAI ${xai.posts.length}`, low);
  expect(low).toContain("less than 10%");
  a.start({ request: "req-1", path: "boat.mp4" });
  const made = await a.answer();
  say(`collect-later collected by its name, requests at xAI ${xai.posts.length}`, made);
  expect(made).toContain('generate_video made "boat.mp4"');
  expect(xai.posts).toHaveLength(1);
});
