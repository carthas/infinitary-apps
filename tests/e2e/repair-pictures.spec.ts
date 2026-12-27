import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import batchesManifest from "../../resources/runbooks/batches/panel/manifest.json" with {
  type: "json",
};
import * as words from "../../resources/runbooks/batches/panel/messages.generated";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { BATCH_HOLD_WORDS } from "../../src/renderer/src/settings/projectsWords";
import type { BatchRecord } from "../../src/shared/batches";
import { panelCommandId } from "../../src/shared/keyboard";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { BRANCH, batchesPanel, CHANGES, HEAD, PANEL, REPO, RUNNING } from "./batchPanelFixtures";
import { panelBody } from "./frames";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { leaveSettings } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { mockSpawnGoal } from "./mockProvider";
import { shownPanelCardBody } from "./panelCards";
import { heroShot, regionShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { served } from "./providerRequest";
import { recordCard } from "./rails";
import { FILED_REPAIR_TITLE, filedRepair } from "./scenarios/filedRepair";
import { settingsSection } from "./settings";
import { focusOn, pressKey, pressKeyTakingFrame, runFromSearch } from "./windowKeys";

/**
 * The Batches panel (docs/forge.md, "The Batches panel"), the captain's ask
 * for a panel on the Batched pull requests runbook, "similar to my rolling
 * alpha panel but only scoped to batched PRs", built from the approved plan.
 *
 * - Promised result: while the runbook is on, the right rail shows the
 *   project's held batch with who has it, the change waiting and the change
 *   left out, and a closed Last day; by keys alone the arrows move through
 *   it, Enter on Open in Settings opens the held batch in Settings →
 *   Projects, and command search's Show your batches puts up the details
 *   card with the failed check, the members and the batch that merged in
 *   the last day, where Enter on a member opens its task.
 * - Data: a batched project whose saved record holds an open batch held on
 *   a failed check, a change in line, a change left out and a batch that
 *   merged two hours ago, written through the registry's own writer before
 *   the launch, with each change's task seeded; a disposable GitHub serves
 *   the batch's pull request at the held version and its failed check.
 * - Completion signal: the panel's rows as drawn, the Settings section
 *   holding the held batch with focus inside it, the details card's rows and
 *   table row, and the task record card of the member pressed there.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData, HOME and GitHub stand-in.
 */

const FAILED = [
  { name: "build", status: "completed", conclusion: "success" },
  { name: "unit-tests", status: "completed", conclusion: "failure" },
];
const PASSED = [
  { name: "build", status: "completed", conclusion: "success" },
  { name: "unit-tests", status: "completed", conclusion: "success" },
];

type Change = keyof typeof CHANGES;
/** Each change's approved version. */
const HEADS: Record<Change, string> = {
  parser: "1111111111111111111111111111111111111111",
  export: "2222222222222222222222222222222222222222",
  legend: "3333333333333333333333333333333333333333",
  axis: "4444444444444444444444444444444444444444",
};

/** The held batch's fix and the commit its checks run at before approval. */
const FIX_HEAD = "5555555555555555555555555555555555555555";
const TRIAL_HEAD = "6666666666666666666666666666666666666666";

/** The latest report line of the held batch's repair, as the board keeps it. */
const REPAIR_REPORT = "The parser change breaks the date tests; a fix is on its branch.";

/**
 * A batched project whose saved record holds batch #31 of two changes held on
 * a failed check, a change in line, a change left out and a batch that merged
 * two hours ago, each change's task seeded, and with `repair` a task recorded
 * as the hold's repair: `working` waits on a rerun it asked for, which the app
 * watches, and `stopped` is idle with nothing watched; launched against a disposable GitHub serving the
 * batch's pull request and its failed check. With `trial`, that repair
 * declared its change the hold's fix and the batch's checks run with it
 * before approval (`OpenBatch.trial`): the pull request sits at that run's
 * commit, its checks still running.
 */
async function launchHeld({
  repair,
  trial = false,
  refusal,
  passed,
}: {
  repair: false | "working" | "stopped";
  trial?: boolean;
  refusal?: { kind: "fix" | "member"; reason: string; notCarried?: boolean };
  /** The checks a rerun declaration at the held version names. */
  passed?: string[];
}) {
  const userDataDir = scratchDir("infinitary-batch-panel-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  github.serveNumbered({
    number: 31,
    branch: BRANCH,
    title: "Batch of 2 changes",
    headSha: trial ? TRIAL_HEAD : HEAD,
  });
  github.setChecks(trial ? RUNNING : refusal?.notCarried ? PASSED : FAILED);
  seedGitHubSignIn(userDataDir);

  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: REPO,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  seedHostedOrigins(db, userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const now = Date.now();
  const keys = {} as Record<Change, string> & { repair?: string };
  for (const id of Object.keys(CHANGES) as Change[]) {
    keys[id] = seedTask(tasks, {
      id: `t-${id}`,
      title: CHANGES[id],
      repoId: REPO,
      repoDir,
      branch: `inf/${id}`,
      status: "idle",
      startPolicy: "on-request",
    }).key;
    // The captain's merge click kept each change's approval at its version, as the
    // batch's members and the change in line carry it; the left-out one's is spent.
    if (id !== "axis")
      seedDelivery(tasks, `t-${id}`, {
        mergeAuthorization: {
          version: 1,
          id: `approval-${id}`,
          generation: 1,
          issuer: "captain",
          at: now - 3 * 60 * 60_000,
          card: { id: `card-${id}`, offerId: `offer-${id}`, actionId: "merge" },
          target: {
            repoId: REPO,
            host: "github.com",
            owner: "o",
            name: "meterlab",
            branch: `inf/${id}`,
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: HEADS[id],
          lineage: [],
          proceedWithOpen: false,
          status: "standing",
        },
      });
  }
  const repairCopy = join(userDataDir, "worktrees", "t-repair");
  if (repair) {
    mkdirSync(repairCopy, { recursive: true });
    keys.repair = seedTask(tasks, {
      id: "t-repair",
      title: "Repair the held batch",
      repoId: REPO,
      repoDir,
      branch: "inf/repair",
      status: "idle",
      startPolicy: "on-request",
      outcome: REPAIR_REPORT,
      // A crewmate without its working copy is put back to open at launch.
      worktreeDir: repairCopy,
    }).key;
    if (refusal?.notCarried)
      seedDelivery(tasks, "t-repair", {
        mergeAuthorization: {
          version: 1,
          id: "approval-repair",
          generation: 1,
          issuer: "captain",
          at: now - 2 * 60_000,
          card: { id: "card-repair", offerId: "offer-repair", actionId: "merge" },
          target: {
            repoId: REPO,
            host: "github.com",
            owner: "o",
            name: "meterlab",
            branch: "inf/repair",
            delivery: "direct-pr",
            method: "squash",
          },
          approvedHead: FIX_HEAD,
          lineage: [],
          proceedWithOpen: false,
          status: "standing",
        },
      });
  }
  // The rerun it asked for, which the app watches; the next read is past the journey's end.
  if (repair === "working")
    seedDelivery(tasks, "t-repair", {
      headSha: HEAD,
      runWatches: [
        {
          runId: 51,
          name: "unit-tests",
          attempt: 2,
          since: now - 2 * 60_000,
          nextAt: now + 60 * 60_000,
        },
      ],
    });
  const change = (id: Change) => ({
    taskId: `t-${id}`,
    branch: `inf/${id}`,
    head: HEADS[id],
    title: CHANGES[id],
    body: "",
    at: now - 3 * 60 * 60_000,
  });
  const record: BatchRecord = {
    line: [change("legend")],
    open: {
      branch: BRANCH,
      base: "0000000000000000000000000000000000000000",
      head: HEAD,
      since: now - 50 * 60_000,
      number: 31,
      url: "https://github.com/o/meterlab/pull/31",
      members: [
        { ...change("parser"), commit: "a".repeat(40) },
        { ...change("export"), commit: HEAD },
        ...(refusal?.notCarried
          ? [
              {
                taskId: "t-repair",
                branch: "inf/repair",
                head: FIX_HEAD,
                title: "Repair the held batch",
                body: "",
                at: now - 2 * 60_000,
                heldBase: HEAD,
                commit: HEAD,
              },
            ]
          : []),
      ],
      hold: refusal?.notCarried
        ? { reason: "checks", head: HEAD, checks: [], detail: refusal.reason, at: now - 4 * 60_000 }
        : { reason: "checks", head: HEAD, checks: ["unit-tests"], at: now - 4 * 60_000 },
      holds: 1,
      ...(repair ? { repair: "t-repair" } : {}),
    },
    repairSet: {
      held: [HEAD],
      members: [
        {
          taskId: "t-parser",
          head: HEADS.parser,
          ...(refusal?.kind === "member"
            ? {
                refusal: {
                  head: HEADS.parser,
                  reason: refusal.reason,
                  at: now - 60_000,
                  cause: "approval" as const,
                },
              }
            : {}),
        },
        { taskId: "t-export", head: HEADS.export },
      ],
      sentBack: [],
      fixes:
        trial || refusal?.kind === "fix"
          ? [
              {
                taskId: "t-repair",
                ...(trial
                  ? {
                      trial: {
                        task: "t-repair",
                        version: FIX_HEAD,
                        head: TRIAL_HEAD,
                        base: "0000000000000000000000000000000000000000",
                        members: [
                          { ...change("parser"), commit: "a".repeat(40) },
                          { ...change("export"), commit: HEAD },
                          {
                            taskId: "t-repair",
                            branch: "inf/repair",
                            head: FIX_HEAD,
                            title: "Repair the held batch",
                            body: "",
                            at: now - 2 * 60_000,
                            heldBase: HEAD,
                            commit: TRIAL_HEAD,
                          },
                        ],
                        at: now - 2 * 60_000,
                      },
                    }
                  : {}),
                ...(refusal?.kind === "fix"
                  ? {
                      refusal: {
                        head: FIX_HEAD,
                        reason: refusal.reason,
                        at: now - 60_000,
                        cause: "combine" as const,
                      },
                    }
                  : {}),
              },
            ]
          : [],
      ...(passed ? { passed: { head: HEAD, checks: passed } } : {}),
    },
    receipts: [],
    leftOut: [
      {
        taskId: "t-axis",
        head: HEADS.axis,
        reason: "it no longer combines with the default branch",
        at: now - 30 * 60_000,
      },
    ],
    finished: [
      {
        number: 30,
        url: "https://github.com/o/meterlab/pull/30",
        formed: now - 3 * 60 * 60_000,
        ended: now - 2 * 60 * 60_000,
        outcome: "merged",
        members: [{ taskId: "t-parser", title: "an earlier change" }],
        holds: 0,
      },
    ],
  };
  new RepoRegistry(db, userDataDir).recordBatch(REPO, record);
  db.close();

  const start = () =>
    launchApp({
      userDataDir,
      withMockProvider: true,
      scenarios: [filedRepair],
      env: { ...github.env, ...SHORT_TICK },
    });
  return { launched: await start(), relaunch: start, github, keys };
}


const state = "before";

test("pictures of a repair filed while a pass runs", async () => {
  test.setTimeout(4 * 60_000);
  const shots = test.info().outputPath("evidence");
  mkdirSync(shots, { recursive: true });
  const { launched: first, relaunch, github } = await launchHeld({ repair: false });
  let launched = first;
  const seen: Record<string, unknown> = {};
  const shoot = async (when: string) => {
    const page = launched.page;
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const who = panelBody(page, PANEL).locator("[data-batches-who]");
    await expect(who).toBeVisible();
    // The view follows the record within a moment; give the changed line time to come.
    await page.waitForTimeout(3_000);
    seen[`panel, ${when}`] = await who.textContent();
    await regionShot(panel, join(shots, `panel-${when}-${state}.png`));
    await runFromSearch(launched.app, page, panelCommandId(PANEL, "open"));
    await pressKeyTakingFrame(
      shownPanelCardBody(page, PANEL, "details").getByRole("button", {
        name: words.batchesPanelOpenSettings(),
      }),
      "Enter",
    );
    const held = settingsSection(page, "projects").locator(`[data-batch-hold="${REPO}"]`);
    await expect(held).toBeVisible();
    seen[`Settings, ${when}`] = await held.locator("[data-batch-hold-who]").textContent();
    await regionShot(held, join(shots, `settings-${when}-${state}.png`));
    await leaveSettings(page);
  };
  const reads = { hold: undefined as ReturnType<typeof github.holdPullReads> | undefined };
  try {
    reads.hold = github.holdPullReads(31);
    await expect.poll(reads.hold.waiting, { timeout: 30_000 }).toBeGreaterThan(0);
    const mock = launched.mockProvider;
    if (!mock) throw new Error("no mock");
    const ask = "Get batch 31 fixed.";
    const answer = mock.scriptFirstmateTurn(
      served({ kind: "user", origin: "captain", body: renderWake(captainTurn(ask, false)) }),
      [
        {
          name: "spawn_crewmate",
          args: {
            title: FILED_REPAIR_TITLE,
            goal: mockSpawnGoal(FILED_REPAIR_TITLE),
            user_words: ask,
            repo_id: REPO,
            shape: { repairs_batch: true },
          },
        },
      ],
    );
    const input = launched.page.locator("textarea, [contenteditable=true]").first();
    await input.click();
    await launched.page.keyboard.type(ask);
    await launched.page.keyboard.press("Enter");
    const filed = async () =>
      (await launched.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
        (task) => task.title === FILED_REPAIR_TITLE,
      )?.key;
    await expect.poll(filed, { timeout: 30_000 }).toBeTruthy();
    seen.key = await filed();
    await shoot("filed");
    seen["the filing's call"] = answer.outcome();
    await launched.close();
    launched = await relaunch();
    await shoot("restarted");
    seen["key after the restart"] = await filed();
  } finally {
    writeFileSync(join(shots, `seen-${state}.json`), JSON.stringify(seen, null, 2));
    reads.hold?.release();
    await launched.close();
    await github.close();
  }
});
void askFirstmate;
