import { spawnSync } from "node:child_process";
import { expect, test } from "@playwright/test";

/** Throwaway: one unit file, three rounds without retries. */
test("the helper's agent test passes three rounds", () => {
  test.setTimeout(20 * 60_000);
  for (let round = 1; round <= 3; round += 1) {
    const run = spawnSync(
      "./node_modules/.bin/vitest",
      ["run", "--retry", "0", "src/core/helper/runAgent.test.ts"],
      { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: undefined } },
    );
    console.log(`round ${round}: exit ${run.status}\n${`${run.stdout}${run.stderr}`.slice(-3000)}`);
    expect(run.status).toBe(0);
  }
});
