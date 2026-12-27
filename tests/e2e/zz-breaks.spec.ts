import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";

/** Throwaway: each deliberate break must fail its own unit tests, and the code as it is must pass them. */
test("each break fails its tests", () => {
  test.setTimeout(60 * 60_000);
  const env = { ...process.env, INFINITARY_E2E_RUN_MINUTES: undefined, GITHUB_ACTIONS: undefined };
  const run = spawnSync("python3", ["scripts/zz-breaks.py", process.cwd()], {
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${run.stdout}\n${run.stderr}`;
  const path = test.info().outputPath("evidence", "breaks.log");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, out);
  console.log(out);
  const results = [...run.stdout.matchAll(/^##### (.*): exit (-?\d+)$/gm)].map((m) => [m[1], m[2]]);
  expect(run.status).toBe(0);
  expect(results).toHaveLength(15);
  expect(results.filter(([name, exit]) => (exit === "0") !== (name === "whole, unbroken"))).toEqual([]);
});
