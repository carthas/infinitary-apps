import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { deviceLabel } from "../../src/shared/devices";
import { englishOf, wordSaid } from "../../src/shared/i18n/said";
import {
  macosAnswerLine,
  macosAsksLine,
  macosQuestionSaid,
} from "../../src/shared/macosQuestionWords";
import {
  standInFolderLog,
  standInPrivacyLog,
  standInRecorderLog,
} from "../helpers/privacyLogStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import { crewRoster } from "./crewRoster";
import { BUILDER, openDevices, seedRemotePairing } from "./deviceFixtures";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { type MockProviderServer, startMockProvider } from "./mockProvider";
import { heroShot, regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import {
  expandDock,
  openRecord,
  recordCard,
  restOnRow,
  rowSummary,
  showRecordTab,
  taskFact,
} from "./rails";
import { HELD_QUESTION_PROBE, heldQuestionTurn } from "./scenarios/heldQuestionTurn";
import { seedSshAddress } from "./sshAddressFixture";
import { starterFor } from "./starters";
import { MAC_ONLY_TAG } from "./tags";
import { pressKey, pressWindowKey, typeInto } from "./windowKeys";

/**
 * Outside request #922: a crewmate's program made macOS ask for a folder on a
 * Mac nobody sat at, and Infinitary said nothing. INF-18541's approved plan:
 * every question macOS puts up for a crewmate's program shows on its task,
 * from the first mate's Mac and every Mac that runs work, until macOS logs its
 * answer; Stop ends that program and no other; a Mac nobody is using ends it by
 * itself; Settings, Devices names a Mac whose question still stands
 * (docs/macos-privacy.md).
 *
 * macOS's own lines, from a whole-disk search on a Mac and from a disposable
 * Mac's held folder questions, are printed by a stand-in log reader for a
 * program that works in the task's own working copy. The completion signals
 * are the task's lines, the window's question and the program's exit status.
 * The journeys need macOS's own `ps` and `lsof`, which find the task.
 */
test.skip(process.platform !== "darwin", "the privacy log and the dialog are macOS's");

const linesOf = async (page: Page, id: string): Promise<string[]> =>
  (await page.evaluate((task) => window.infinitary.tasks.detail(task), id)).events.map(
    (event: { text: string }) => event.text,
  );
const count = (lines: string[], line: string) => lines.filter((each) => each === line).length;

// The program file that search's own log names.
const APP_DATA = { question: "app-data", program: "2.1.309" };
const DOCUMENTS = { question: "documents", program: "ls" };

const closing = (
  computer: string,
  state: "refused" | "stopped" | "ended",
  asked: typeof DOCUMENTS,
) => macosAnswerLine(computer, { id: "", ...asked, state, agoMs: 0 }).text;


/** Runs `ask` and waits until the task's Now says macOS asks, then answers what the window was told. */
async function questionShownAfter(
  page: Page,
  task: { id: string; key: string },
  ask: () => Promise<void>,
) {
  await expandDock(page, "now");
  await ask();
  const prompt = () =>
    page.evaluate((id) => window.infinitary.devices.macPrompt?.(id) ?? null, task.id);
  await expect.poll(prompt, { timeout: 60_000 }).not.toBeNull();
  const shown = await prompt();
  if (!shown?.question || shown.program === undefined) throw new Error("The question was answered");
  const asked = { question: shown.question, program: shown.program };
  await restOnRow(page, task.key);
  const summary = rowSummary(page).locator("[data-crew-summary]");
  await expect(taskFact(summary, "now")).toHaveText(macosAsksLine(shown.computer, asked).text);
  return shown;
}


function windowWords(computer: string): string {
  const fact = macosQuestionSaid(computer, DOCUMENTS);
  return wordSaid(fact) ?? englishOf(fact);
}

/**
 * INF-17679: "the app names it and stops it at once". A program in a
 * crewmate's working copy opens the microphone on the app's permission, by
 * made-up lines of macOS's log, since a real one needs a real microphone.
 * The program is real, and so is its end.
 */

const GROK = starterFor("xai", "medium");
const PRIVACY_LOG = "INFINITARY_PRIVACY_LOG";
const logBefore = process.env[PRIVACY_LOG];
const runs: HelperRun[] = [];
const apps: LaunchedApp[] = [];
const providers: MockProviderServer[] = [];
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  if (logBefore === undefined) delete process.env[PRIVACY_LOG];
  else process.env[PRIVACY_LOG] = logBefore;
  await catalogRefreshesSettled();
  for (const app of apps.splice(0)) await app.close();
  for (const provider of providers.splice(0)) await provider.close();
});

function projectWithOrigin(): string {
  const root = scratchDir("infinitary-e2e-mac-question-");
  const origin = join(root, "origin.git");
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd });
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  git(website, ["add", "-A"]);
  git(website, ["-c", "user.name=E2E", "-c", "user.email=e2e@localhost", "commit", "-qm", "start"]);
  git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  return website;
}

function seedGrokKey(dir: string): void {
  seedAccountStore(dir, "xai", "acct_crew");
  seedAccountAuth(dir, "xai", "acct_crew", { xai: { type: "api_key", key: "disposable-key" } });
  seedAccountRegistry(dir, [
    {
      id: "acct_crew",
      providerId: "xai",
      kind: "api_key",
      label: "Crew",
      enabled: true,
      createdAt: 1,
    },
  ]);
}

function grokModels(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers.xai = {
    ...config.providers[MOCK_PROVIDER_ID],
    models: [{ id: GROK, name: "Mock Grok", input: ["text", "image"] }],
  };
  return JSON.stringify(config);
}

/** The app with a second Mac beside it that runs work, whose macOS log and whose person are stand-ins. */
async function homeWithSecondMac(someoneUsing: () => boolean) {
  const userDataDir = scratchDir("infinitary-e2e-mac-question-home-");
  seedGrokKey(userDataDir);
  // One stand-in across the home's restart, so the crewmate's open turn outlives it.
  const provider = await startMockProvider({ scenarios: [heldQuestionTurn] });
  providers.push(provider);
  // The home has its own log, which stays silent: this question is the other Mac's.
  const launch = async (env: Record<string, string> = {}) => {
    const app = await launchApp({
      userDataDir,
      reuseMockProvider: provider,
      modelsJson: grokModels,
      env: { [PRIVACY_LOG]: standInFolderLog().program, ...env },
    });
    apps.push(app);
    return app;
  };
  const app = await launch();
  const invite = await app.page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const dataDir = scratchDir("infinitary-e2e-mac-question-computer-");
  seedGrokKey(dataDir);
  mkdirSync(join(dataDir, "pi-base"), { recursive: true });
  writeFileSync(join(dataDir, "pi-base", "models.json"), grokModels(provider.port));
  const joined = await joinHome({
    text: invite.link,
    dataDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: "Mac mini", user: BUILDER },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  const { deviceId } = joined.grant;
  const log = standInFolderLog();
  process.env[PRIVACY_LOG] = log.program;
  const helper = startHelper({
    dataDir,
    say: () => {},
    retryMs: [50],
    log: () => {},
    someoneUsing,
  });
  if (!helper.ok) throw new Error(helper.reason);
  runs.push(helper.run);
  const inReach = () =>
    expect
      .poll(() => helper.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toBe("in-reach");
  await inReach();
  return { app, launch, provider, userDataDir, deviceId, dataDir, log, inReach };
}


test("picture", { tag: MAC_ONLY_TAG }, async () => {
  test.setTimeout(420_000);
  const OUT = join(process.cwd(), "playwright-report", "alone", "pictures");
  mkdirSync(OUT, { recursive: true });
  const { app, provider, deviceId, dataDir, log } = await homeWithSecondMac(() => false);
  const { page } = app;
  await page.evaluate((id) => window.infinitary.devices.rename(id, "Mac mini"), deviceId);
  const task = await commission(app, deviceId);
  await expect.poll(() => provider.heldRequests(), { timeout: 90_000 }).toBe(1);
  await questionShownAfter(page, task, () => log.hold(join(dataDir, "worktrees", task.id)));
  await expect.poll(() => log.ended(), { timeout: 200_000 }).toBe("137");
  await expect
    .poll(
      async () => (await linesOf(page, task.id)).some((l) => l.includes("Infinitary ended ls")),
      { timeout: 60_000 },
    )
    .toBe(true);
  await openRecord(page, task.key, task.id);
  for (const view of ["info", "activity"] as const) {
    await showRecordTab(page, view);
    await windowShot(page, join(OUT, `after-${view}-window.png`));
    await regionShot(recordCard(page), join(OUT, `after-${view}.png`));
  }
  await showRecordTab(page, "info");
  await heroShot(app.app, page, {
    region: recordCard(page),
    name: "held-command-ended-unattended",
    dir: OUT,
  });
});

/** Has Firstmate start one task on the second Mac, and answers once that Mac has it. */
async function commission(
  app: LaunchedApp,
  deviceId: string,
): Promise<{ id: string; key: string }> {
  const { page } = app;
  if (!app.mockProvider) throw new Error("Asking Firstmate needs the mock provider");
  const { repo } = await page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin(), device: deviceId },
  );
  const title = "Sort the invoices";
  const words = `${HELD_QUESTION_PROBE}: ${title}.`;
  await waitForFirstmateIdle(page);
  const answer = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [
      {
        name: "spawn_crewmate",
        args: {
          title,
          goal: words,
          user_words: words,
          repo_id: repo.id,
          shape: { kind: "fix", skipped_plan_because: "A bounded journey" },
        },
      },
    ],
  );
  const input = promptInput(page);
  await pressWindowKey(app.app, "l", ["meta"]);
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+A");
  await typeInto(input, words);
  await input.press("Enter");
  await expect.poll(answer.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  const task = tasks.find((each) => each.title === title);
  if (!task) throw new Error(`No task "${title}" was started`);
  const detail = () => page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
  await expect.poll(async () => (await detail()).executionDeviceId).toBe(deviceId);
  return { id: task.id, key: task.key };
}
