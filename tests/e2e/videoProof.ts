import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { consumerConfigMessage, grpcWebOkBody } from "../support/grpcWebEncoder";
import { seedAccountAuth, seedAccountRegistry, seedAccountRoot, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import type { LaunchedApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, type Scenario } from "./mockProvider";
import { promptInput } from "./prompt";
import { requestToolNames, served, sinceLastAsked } from "./providerRequest";
import { starterFor } from "./starters";
import { focusOn, pressKey, pressWindowKey, typeInto } from "./windowKeys";

/** Live observations of the video rules in the built app; never part of the change. */
export const TOKEN = "grok-subscription-token";
export const GROK = starterFor("xai", "medium");
export const CLIP = readFileSync(join(import.meta.dirname, "../fixtures/demo/moving-box.mp4"));
export const STILL = readFileSync(join(import.meta.dirname, "../fixtures/viewable/moving-box.jpg")).toString("base64");
export const say = (step: string, seen: unknown) => console.log(`PROOF ${step} => ${typeof seen === "string" ? seen : JSON.stringify(seen)}`);

export async function xaiStandIn() {
  const at = { used: 29 as number | "unreadable", state: "making" as "making" | "done" | "gone", post: 200, usedOnceDone: undefined as number | undefined, meterHeld: undefined as Promise<void> | undefined, meterAsked: 0 };
  const posts: { authorization: string | undefined; model: string }[] = [];
  const asked: string[] = [];
  let origin = "";
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const json = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.url === "/meter") {
        at.meterAsked += 1;
        await at.meterHeld;
        if (at.used === "unreadable") return json(500, {});
        response.writeHead(200, { "content-type": "application/grpc-web+proto", "grpc-status": "0" });
        response.end(Buffer.from(grpcWebOkBody(consumerConfigMessage({ percentUsed: at.used }))));
      } else if (request.url === "/v1/videos/generations") {
        posts.push({ authorization: request.headers.authorization, model: JSON.parse(Buffer.concat(chunks).toString("utf8")).model });
        if (at.post !== 200) return json(at.post, { error: "refused" });
        json(200, { request_id: `req-${posts.length}` });
      } else if (request.url?.startsWith("/v1/videos/")) {
        asked.push(request.url);
        if (at.state === "making") return json(202, { status: "pending", progress: 40 });
        if (at.state === "gone") return json(404, { error: "not found" });
        if (at.usedOnceDone !== undefined) at.used = at.usedOnceDone;
        json(200, { status: "done", video: { url: `${origin}/made.mp4`, duration: 6, respect_moderation: true }, usage: { cost_in_usd_ticks: 4_800_000_000 } });
      } else if (request.url === "/made.mp4") {
        response.writeHead(200, { "content-type": "video/mp4" });
        response.end(CLIP);
      } else json(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { at, posts, asked, video: `${origin}/v1`, meter: `${origin}/meter`, stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

type Args = Extract<ScriptedCall, { name: "generate_video" }>["args"];

/** A crewmate that makes each call when the journey says so, and waits with a short command between. */
export function puppet(marker: string) {
  let next: Args | undefined;
  let before = 0;
  let turns = 0;
  let last: string[] = [];
  let offered: boolean | undefined;
  const scenario: Scenario = () => ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(marker)) return undefined;
    const tools = requestToolNames(body);
    if (!tools.includes("bash")) return undefined;
    offered = tools.includes("generate_video");
    const { results } = sinceLastAsked(body, (words) => !words.includes("Goal:"));
    last = results.filter((each) => each.startsWith("generate_video "));
    if (next) {
      const args = next;
      next = undefined;
      return { calls: [{ name: "generate_video", args }] };
    }
    turns += 1;
    return { calls: [{ name: "bash", args: { command: `sleep 2; echo watch ${turns}` } }] };
  };
  return {
    scenario,
    offered: () => offered,
    /** Hands the crewmate its next call. */
    start(args: Args) { before = last.length; next = args; },
    taken: () => next === undefined,
    async answer(timeout = 90_000) {
      await expect.poll(() => last.length, { timeout }).toBeGreaterThan(before);
      return last.at(-1) as string;
    },
  };
}

export async function crewmate(page: LaunchedApp["page"], title: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await input.press("Enter");
}

export async function flipVideoSwitch(launched: LaunchedApp, to: boolean): Promise<void> {
  await pressWindowKey(launched.app, ",", ["meta"]);
  const tab = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  const grok = launched.page.locator("[data-intelligence-block='video-generation']").getByRole("switch", { name: m.settingsVideoGenerationAllow({ source: "Grok" }) });
  await focusOn(grok);
  await expect(grok).toHaveAttribute("aria-checked", String(!to));
  await pressKey(grok, "Space");
  await expect(grok).toHaveAttribute("aria-checked", String(to));
  await pressKey(grok, "Escape");
}

export function seedGrok(userDataDir: string, token = TOKEN): void {
  seedAccountRoot(userDataDir);
  seedAccountStore(userDataDir, "xai", "acct-grok");
  seedAccountAuth(userDataDir, "xai", "acct-grok", {
    xai: {
      type: "oauth",
      access: token,
      refresh: "r",
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
    },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: "acct-grok",
      providerId: "xai",
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
  ]);
}

/** The stand-in's models, with Grok's crew model answering there too. */
export function grokModels(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers.xai = {
    ...config.providers[MOCK_PROVIDER_ID],
    models: [{ id: GROK, name: "Mock Grok", input: ["text", "image"] }],
  };
  return JSON.stringify(config);
}

/** A project where it lives, a bare repository on this disk, and the home's clone of it. */
export function projectWithOrigin(): string {
  const root = scratchDir("infinitary-e2e-video-proof-");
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

/** The captain's words, answered by a Firstmate turn that makes `calls`. */
export async function ask(app: LaunchedApp, words: string, calls: ScriptedCall[]): Promise<void> {
  if (!app.mockProvider) throw new Error("Asking Firstmate needs the mock provider");
  await waitForFirstmateIdle(app.page);
  const answer = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    calls,
  );
  const input = promptInput(app.page);
  await pressWindowKey(app.app, "l", ["meta"]);
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+A");
  await typeInto(input, words);
  await input.press("Enter");
  await expect
    .poll(answer.outcome, { timeout: 30_000 })
    .toMatchObject({ state: "closed", results: calls.map(() => expect.any(String)) });
}


/** The model chosen in the home's Settings, by keyboard. */
export async function pickLite(launched: LaunchedApp): Promise<void> {
  await pressWindowKey(launched.app, ",", ["meta"]);
  const tab = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  const menu = launched.page.locator("[data-intelligence-block='video-generation']").getByRole("combobox", { name: m.settingsVideoGenerationModel() });
  await focusOn(menu);
  await pressKey(menu, "g");
  await expect(menu).toHaveValue("lite");
  await pressKey(menu, "Escape");
}
