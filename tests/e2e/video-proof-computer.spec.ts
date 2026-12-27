import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { changesWithout } from "../../src/core/connection/contractChanges";
import { joinHome } from "../../src/core/helper/join";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { ask, CLIP, flipVideoSwitch, grokModels, pickLite, projectWithOrigin, puppet, STILL, say, seedGrok, xaiStandIn } from "./videoProof";

const NAMES = ["INFINITARY_GROK_VIDEO_URL", "INFINITARY_GROK_USAGE_URL"] as const;
const apps: LaunchedApp[] = [];
const runs: HelperRun[] = [];
const stops: (() => Promise<void>)[] = [];
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  await catalogRefreshesSettled();
  for (const app of apps.splice(0)) await app.close().catch(() => {});
  while (stops.length) await stops.pop()?.();
  for (const name of NAMES) delete process.env[name];
});
const MARKER = "first proof crew";

async function homeAndComputer(older: boolean) {
  process.env.PI_OFFLINE = "1";
  const xai = await xaiStandIn();
  stops.push(xai.stop);
  const userDataDir = scratchDir("infinitary-video-proof-home-");
  // The home's own Grok is a key, which makes no video: a request can only be the computer's.
  seedAccountStore(userDataDir, "xai", "acct_crew");
  seedAccountAuth(userDataDir, "xai", "acct_crew", { xai: { type: "api_key", key: "disposable-key" } });
  seedAccountRegistry(userDataDir, [{ id: "acct_crew", providerId: "xai", kind: "api_key", label: "Crew", enabled: true, createdAt: 1 }]);
  const crew = puppet(MARKER);
  const app = await launchApp({ userDataDir, withMockProvider: true, scenarios: [crew.scenario], modelsJson: grokModels });
  apps.push(app);
  const invite = await app.page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const dataDir = scratchDir("infinitary-video-proof-computer-");
  const port = app.mockProvider?.port;
  if (!port) throw new Error("no stand-in model");
  seedGrok(dataDir, "the-computers-own-grok");
  mkdirSync(join(dataDir, "pi-base"), { recursive: true });
  writeFileSync(join(dataDir, "pi-base", "models.json"), grokModels(port));
  const joined = await joinHome({ text: invite.link, dataDir, io: { say: () => {}, ask: async () => "yes" }, device: { name: "Mac mini", user: { name: "builder", uid: (process.getuid?.() ?? userInfo().uid) + 1000 } }, timeoutMs: 5_000 });
  if (!joined.ok) throw new Error(joined.reason);
  // Only the computer's own code is told where xAI's stand-in is; the home is told nothing.
  process.env.INFINITARY_GROK_VIDEO_URL = xai.video;
  process.env.INFINITARY_GROK_USAGE_URL = xai.meter;
  const started = startHelper({
    dataDir,
    say: () => {},
    retryMs: [50],
    log: () => {},
    mediaProbe: async ({ stills }) => ({ ok: true, width: 480, height: 270, durationMs: 3000, ...(stills ? { stills: [STILL, STILL, STILL] } : {}) }),
    ...(older ? { changes: changesWithout("video-generation") ?? [] } : {}),
  });
  if (!started.ok) throw new Error(started.reason);
  runs.push(started.run);
  await expect.poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS }).toBe("in-reach");
  const deviceId = joined.grant.deviceId;
  if (!older) await pickLite(app);
  const { repo } = await app.page.evaluate(async ({ path, device }) => {
    const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
    await window.infinitary.devices.runsOn(result.repo.id, device);
    return result;
  }, { path: projectWithOrigin(), device: deviceId });
  const goal = `Boat clip: ${MARKER}`;
  // e2e-typed-words: the captain asks for a task in the project
  await ask(app, "Make the boat clip for website.", [{ name: "spawn_crewmate", args: { title: "Make the boat clip", goal, user_words: goal, repo_id: repo.id, shape: { skipped_plan_because: "One short clip" } } }]);
  const placed = async () => (await app.page.evaluate(() => window.infinitary.tasks.board())).tasks.find((task) => task.title === "Make the boat clip")?.executionDeviceId;
  await expect.poll(placed, { timeout: 60_000 }).toBe(deviceId);
  return { app, crew, xai, userDataDir, dataDir, run: started.run };
}

const booked = (dir: string) => readSavedData(dir, (db) => db.prepare("SELECT t.title AS task, u.account_id, u.model, u.cost FROM usage_events u JOIN tasks t ON t.id = u.task_id WHERE u.model LIKE 'grok-imagine-video%'").all());
const cliped = (dir: string, name: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(name)).map((path) => readFileSync(join(dir, path)).equals(CLIP));

test("work-computer: the video is made there, booked at the home, and nothing leaves with the switch off or the home closed", async () => {
  test.setTimeout(400_000);
  const { app, crew, xai, userDataDir, dataDir } = await homeAndComputer(false);
  await expect.poll(() => crew.offered(), { timeout: 90_000 }).toBe(true);
  xai.at.state = "done";
  crew.start({ prompt: "A paper boat", path: "boat.mp4" });
  const made = await crew.answer();
  say(`work-computer made there with sign-in ${xai.posts[0]?.authorization}, model ${xai.posts[0]?.model}`, made);
  expect(made).toContain('generate_video made "boat.mp4"');
  expect(xai.posts).toEqual([{ authorization: "Bearer the-computers-own-grok", model: "grok-imagine-video-1.5-lite" }]);
  expect(cliped(dataDir, "boat.mp4")).toEqual([true]);
  expect(cliped(userDataDir, "boat.mp4")).toEqual([]);
  await expect.poll(() => booked(userDataDir), { timeout: 30_000 }).toHaveLength(1);
  say("work-computer booked at the home", booked(userDataDir));
  expect(readSavedData(userDataDir, (db) => new SettingsStore(db).getVideoGeneration())).toMatchObject({ model: "lite" });
  await flipVideoSwitch(app, false);
  crew.start({ prompt: "A paper boat", path: "off.mp4" });
  const off = await crew.answer();
  say(`work-computer the home's switch off, requests at xAI ${xai.posts.length}`, off);
  expect(off).toContain("Grok is off under Video generation");
  expect(xai.posts).toHaveLength(1);
  await flipVideoSwitch(app, true);
  // The call is under way, its allowance being read, when the home leaves.
  let release: () => void = () => {};
  xai.at.meterHeld = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked = xai.at.meterAsked;
  crew.start({ prompt: "A paper boat", path: "alone.mp4" });
  await expect.poll(() => xai.at.meterAsked, { timeout: 60_000 }).toBeGreaterThan(asked);
  // The home's app quits; the crewmate's model, a stand-in of this process, goes on answering.
  const gone = new Promise<void>((resolve) => app.app.once("close", () => resolve()));
  await app.app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => undefined);
  await gone;
  await expect.poll(() => runs[0]?.state().contact, { timeout: 30_000 }).not.toBe("in-reach");
  xai.at.meterHeld = undefined;
  release();
  // A request of an absent home waits for it (sessionHostAsks.ts), so the call is held: 30 seconds with no answer and nothing at xAI.
  await expect(crew.answer(30_000)).rejects.toThrow();
  say(`work-computer the home out of reach for 30 seconds (${runs[0]?.state().contact}), requests at xAI`, xai.posts.length);
  expect(xai.posts).toHaveLength(1);
  const provider = app.mockProvider;
  if (!provider) throw new Error("no stand-in model");
  const back = await launchApp({ userDataDir, reuseMockProvider: provider, modelsJson: grokModels });
  apps.push(back);
  const later = await crew.answer(120_000);
  say(`work-computer the home is back, requests at xAI ${xai.posts.length}`, later);
  expect(later).toContain('generate_video made "alone.mp4"');
  expect(xai.posts).toHaveLength(2);
  await expect.poll(() => booked(userDataDir), { timeout: 30_000 }).toHaveLength(2);
  say("work-computer both booked at the home", booked(userDataDir));
});

test("work-computer: a computer without the change is not offered the tool", async () => {
  test.setTimeout(200_000);
  const { crew, xai } = await homeAndComputer(true);
  await expect.poll(() => crew.offered(), { timeout: 90_000 }).toBe(false);
  say("work-computer an older computer: tool offered", crew.offered());
  expect(xai.posts).toHaveLength(0);
});
