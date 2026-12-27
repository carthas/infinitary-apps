import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { CLIP, crewmate, flipVideoSwitch, grokModels, puppet, say, seedGrok, xaiStandIn } from "./videoProof";

let apps: LaunchedApp[] = [];
const stops: (() => Promise<void>)[] = [];
test.afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => {});
  while (stops.length) await stops.pop()?.();
});
const clip = (path: string) => ({ prompt: "A paper boat", path });
const fileIn = (dir: string, name: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(name)).map((path) => readFileSync(join(dir, path)).equals(CLIP));

test("leave-rule: each condition that does not hold keeps the request here", async () => {
  test.setTimeout(400_000);
  const xai = await xaiStandIn();
  stops.push(xai.stop);
  const userDataDir = scratchDir("infinitary-video-proof-leave-");
  seedGrok(userDataDir);
  const a = puppet("first proof crew");
  const b = puppet("second proof crew");
  const app = await launchApp({ userDataDir, withMockProvider: true, modelsJson: grokModels, scenarios: [a.scenario, b.scenario], env: { INFINITARY_GROK_VIDEO_URL: xai.video, INFINITARY_GROK_USAGE_URL: xai.meter } });
  apps.push(app);
  await crewmate(app.page, "Boat first proof crew");
  await crewmate(app.page, "Shore second proof crew");
  await expect.poll(() => [a.offered(), b.offered()], { timeout: 90_000 }).toEqual([true, true]);
  const refused = async (who: typeof a, step: string, words: string, posts: number) => {
    who.start(clip(`${step.replaceAll(" ", "-")}.mp4`));
    const text = await who.answer();
    say(`leave-rule ${step}, requests at xAI ${xai.posts.length}`, text);
    expect(text).toContain(words);
    expect(xai.posts).toHaveLength(posts);
  };
  xai.at.used = 90.5;
  await refused(a, "9.5 percent left", "less than 10%", 0);
  xai.at.used = "unreadable";
  await refused(a, "meter unreadable", "could not be read", 0);
  xai.at.used = 29;
  await flipVideoSwitch(app, false);
  await refused(a, "switch off", "Grok is off under Video generation", 0);
  await flipVideoSwitch(app, true);
  xai.at.used = 90;
  a.start(clip("boat.mp4"));
  await expect.poll(() => xai.posts.length, { timeout: 60_000 }).toBe(1);
  say("leave-rule exactly 10 percent left", "one request reached xAI");
  await refused(b, "another video running on the account", "one at a time", 1);
  xai.at.state = "done";
  const made = await a.answer();
  say("leave-rule the running video ended", made);
  expect(made).toContain('generate_video made "boat.mp4"');
  expect(fileIn(userDataDir, "boat.mp4")).toEqual([true]);
  xai.at.used = 29;
  xai.at.post = 403;
  await refused(b, "xAI refuses the plan", "xAI refused videos for this Grok subscription", 2);
  await refused(a, "after the plan refusal", "xAI refused videos for the Grok subscription here", 2);
});

test("leave-rule: a Grok subscription that is off offers no tool", async () => {
  test.setTimeout(200_000);
  const xai = await xaiStandIn();
  stops.push(xai.stop);
  const userDataDir = scratchDir("infinitary-video-proof-off-");
  seedGrok(userDataDir);
  seedAccountStore(userDataDir, "xai", "acct-key");
  seedAccountAuth(userDataDir, "xai", "acct-key", { xai: { type: "api_key", key: "disposable-key" } });
  const createdAt = Date.parse("2026-08-01T00:00:00Z");
  seedAccountRegistry(userDataDir, [
    { id: "acct-key", providerId: "xai", kind: "api_key", label: "Key", enabled: true, createdAt },
    { id: "acct-grok", providerId: "xai", kind: "subscription_oauth", label: "Personal", enabled: false, createdAt },
  ]);
  const a = puppet("first proof crew");
  const app = await launchApp({ userDataDir, withMockProvider: true, modelsJson: grokModels, scenarios: [a.scenario], env: { INFINITARY_GROK_VIDEO_URL: xai.video, INFINITARY_GROK_USAGE_URL: xai.meter } });
  apps.push(app);
  await crewmate(app.page, "Boat first proof crew");
  await expect.poll(() => a.offered(), { timeout: 90_000 }).toBe(false);
  say("leave-rule the subscription off, an xAI key on: tool offered", a.offered());
  expect(xai.posts).toHaveLength(0);
});

test("collect-later: a restart loses no video, and only its own task collects it", async () => {
  test.setTimeout(400_000);
  const xai = await xaiStandIn();
  stops.push(xai.stop);
  const userDataDir = scratchDir("infinitary-video-proof-restart-");
  seedGrok(userDataDir);
  const a = puppet("first proof crew");
  const b = puppet("second proof crew");
  const env = { INFINITARY_GROK_VIDEO_URL: xai.video, INFINITARY_GROK_USAGE_URL: xai.meter };
  const first = await launchApp({ userDataDir, withMockProvider: true, modelsJson: grokModels, scenarios: [a.scenario, b.scenario], env });
  apps.push(first);
  await crewmate(first.page, "Boat first proof crew");
  await crewmate(first.page, "Shore second proof crew");
  await expect.poll(() => [a.offered(), b.offered()], { timeout: 90_000 }).toEqual([true, true]);
  a.start(clip("boat.mp4"));
  await expect.poll(() => xai.posts.length, { timeout: 60_000 }).toBe(1);
  const provider = first.mockProvider;
  if (!provider) throw new Error("no stand-in model");
  // The app quits while xAI is still making the video; the stand-in model outlives it.
  const kept = { ...provider, close: async () => {} };
  first.mockProvider = kept;
  const quit = await first.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  void quit;
  await first.close().catch(() => {});
  apps = [];
  say("collect-later the app quit while the video was being made, requests at xAI", xai.posts.length);
  xai.at.state = "done";
  // A stopped stand-in is started again on a port of its own by the second launch.
  const app = await launchApp({ userDataDir, withMockProvider: true, modelsJson: grokModels, scenarios: [a.scenario, b.scenario], env });
  apps.push(app);
  a.start(clip("again.mp4"));
  const named = await a.answer(120_000);
  say(`collect-later after the restart a new video is asked, requests at xAI ${xai.posts.length}`, named);
  expect(named).toContain('request "req-1"');
  expect(xai.posts).toHaveLength(1);
  b.start({ request: "req-1", path: "taken.mp4" });
  const other = await b.answer(120_000);
  say("collect-later another task names the request", other);
  expect(other).toContain("this task sent no request by that name");
  await flipVideoSwitch(app, false);
  xai.at.used = 97;
  a.start({ request: "req-1", path: "boat.mp4" });
  const made = await a.answer();
  say(`collect-later the switch off and 3% left, requests at xAI ${xai.posts.length}`, made);
  expect(made).toContain('generate_video made "boat.mp4"');
  expect(xai.posts).toHaveLength(1);
  expect(fileIn(userDataDir, "boat.mp4")).toEqual([true]);
  await flipVideoSwitch(app, true);
  xai.at.used = 29;
  xai.at.state = "gone";
  a.start(clip("lost.mp4"));
  const gone = await a.answer();
  say("collect-later xAI refuses the request for good", gone);
  expect(gone).toContain("xAI no longer gives a video for this request");
  xai.at.state = "done";
  a.start(clip("next.mp4"));
  const next = await a.answer();
  say(`collect-later the account is free again, requests at xAI ${xai.posts.length}`, next);
  expect(next).toContain('generate_video made "next.mp4"');
  expect(xai.posts).toHaveLength(3);
});
