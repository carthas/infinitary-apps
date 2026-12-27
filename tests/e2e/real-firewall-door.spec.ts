import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, globSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { fetchCertificate } from "../../src/core/browsers/tailscaleApp";
import { scratchDir } from "../helpers/scratchDirs";
import { disposableCertificate, shellStandIn, TAILSCALE_NAME, tailscaleStatus } from "../helpers/tailscaleAppStandIn";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { regionShot, windowShot } from "./pictures";

/**
 * One change's live proof: the app, a real Linux firewall, and another device on a real Tailscale network. It is never
 * part of the suite. The network is served on the machine itself, so a stand-in answers for the computer's public name
 * and its certificate alone; its address, its packet rules and its setting are the Tailscale app's own.
 */

const PARTS = "tests/e2e/real-firewall-door";
const DOOR = 47_624;
const CONNECTION = 47_623;
/** This machine's Tailscale address, read once its network is up. */
let HERE = "";
const ONLY_BROWSERS = "The firewall on this computer may keep out browsers on your other devices. To let them in, run this once in a terminal:";
const ONLY_COMPUTERS = "The firewall on this computer may keep your other computers out. To let them in, run this once in a terminal:";
const BOTH = "The firewall on this computer may keep out your other computers, and browsers on your other devices. To let them in, run this once in a terminal:";

let log = "";
let steps: string[] = [];
function note(line: string): void {
  steps.push(line);
  writeFileSync(log, `${steps.join("\n")}\n`);
}

const root = (...args: string[]) => {
  const ran = spawnSync("sudo", ["bash", join(PARTS, "firewall.sh"), ...args], { encoding: "utf8", timeout: 300_000 });
  note(`$ firewall.sh ${args.join(" ")}\n${ran.stdout}${ran.stderr}`.trimEnd());
  expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
};

/** What the other device gets at a port: the HTTP status, or 000 when nothing answers it while the network carries traffic. */
function dial(port: number): string {
  root("reach");
  const url = port === DOOR ? `https://${TAILSCALE_NAME}:${port}/pair` : `http://${HERE}:${port}/`;
  const ran = spawnSync(
    "sudo",
    ["ip", "netns", "exec", "device", "curl", "-sSk", "-m", "10", "--resolve", `${TAILSCALE_NAME}:${port}:${HERE}`, "-o", "/dev/null", "-w", "%{http_code} connected after %{time_connect} s, TLS after %{time_appconnect} s, over after %{time_total} s", url],
    { encoding: "utf8" },
  );
  note(`the other device dials ${port}: ${ran.stdout} ${ran.stderr.trim()}`);
  return ran.stdout.slice(0, 3);
}

/** The other device's browser opens the link. */
function openThere(link: string, picture: string): { reached: boolean; status?: number; title?: string; why?: string } {
  const ran = spawnSync(
    "sudo",
    ["-E", "ip", "netns", "exec", "device", "sudo", "-E", "-u", process.env.USER ?? "runner", process.execPath, join(PARTS, "device.mjs"), link, HERE, picture],
    { encoding: "utf8", timeout: 90_000 },
  );
  note(`the other device's browser opens the link: ${ran.stdout.trim()} ${ran.status === 0 ? "" : ran.stderr.trim()}`);
  return JSON.parse(ran.stdout.trim().split("\n").at(-1) ?? "{}");
}

const said = async (page: Page, under: "panel" | "address") => {
  const line = page.locator(`[data-device-firewall][data-under="${under}"]`);
  const all = await line.evaluateAll((boxes) =>
    boxes.map((box) => [...box.children].map((child) => child.textContent ?? "")),
  );
  note(`Settings says, ${under}: ${all.length ? all.map((parts) => parts.join(" | ")).join(" || ") : "nothing"}`);
  return all;
};

/** The person runs the notice's own command, exactly as it stands in the window. */
function runCommand(command: string): void {
  const ran = spawnSync("bash", ["-c", command], { encoding: "utf8", timeout: 60_000 });
  note(`$ ${command}\n${ran.stdout}${ran.stderr}`.trimEnd());
  expect(ran.status, ran.stderr).toBe(0);
}

/** Leaves Devices and comes back once the home may look again, ten seconds after its last look. */
async function readAgain(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "General", exact: true }).click();
  await page.waitForTimeout(11_000);
  await page.getByRole("tab", { name: "Devices", exact: true }).click();
  await expect(page.locator("[data-devices]")).toBeVisible();
  await page.waitForTimeout(3_000);
}

async function home() {
  const made = disposableCertificate();
  writeFileSync(join(made, "status.json"), tailscaleStatus({ addresses: [HERE] }));
  const tailscale = shellStandIn(
    "tailscale",
    `[ "$1" = status ] && exec cat '${join(made, "status.json")}'
[ "$1" = cert ] && exec cat '${join(made, "cert.pem")}' '${join(made, "key.pem")}'
exec /usr/bin/tailscale "$@"`,
  );
  const userDataDir = scratchDir("infinitary-real-firewall-");
  await fetchCertificate(tailscale, TAILSCALE_NAME, join(userDataDir, "browsers"));
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: {
      INFINITARY_BROWSER_DOOR_PORT: String(DOOR),
      INFINITARY_TAILSCALE_APP_BIN: tailscale,
      INFINITARY_STAND_IN_ADDRESSES: "192.168.1.24",
      INFINITARY_STAND_IN_NETWORK_NAME: "studio.local",
    },
  });
  await resizeWindow(launched.app, launched.page, { width: 1280, height: 900 });
  return launched;
}

async function openLink(page: Page, warned = true) {
  const add = page.locator('[data-device-add="browser"]');
  await add.scrollIntoViewIfNeeded();
  await add.press("Enter");
  const panel = page.locator("[data-browser-panel]");
  const link = panel.getByText(new RegExp(`^https://${TAILSCALE_NAME}`)).first();
  await expect(link).toBeVisible({ timeout: 30_000 });
  if (warned) await expect(panel.locator("[data-device-firewall]")).toBeVisible({ timeout: 20_000 });
  // The look a link starts takes under a second here; a line that should not come has had time to.
  else await page.waitForTimeout(5_000);
  return { panel, there: (await link.textContent()) ?? "", here: (await panel.locator("[data-browser-link]").first().textContent()) ?? "" };
}

test.describe.configure({ mode: "serial" });

/** The run stops at its first failed test, so each scenario keeps its own result and the last test fails for all of them. */
const failed: string[] = [];
/** The two the other device's browser takes part in. Run 52074856771 settled the other three, and nothing they use changed. */
const AGAIN = ["firewalld-door-port-closed", "ufw-on-tailscale-rules-on"];
const scenario = (title: string, body: () => Promise<void>) =>
  AGAIN.includes(title.split(":")[0] ?? "") &&
  test(title, async () => {
    try {
      await body();
      note("RESULT: every step was as expected");
    } catch (error) {
      failed.push(title);
      note(`RESULT: failed\n${(error as Error).message}\n${(error as Error).stack?.split("\n").filter((line) => line.includes("spec.ts")).join("\n")}`);
      const now = spawnSync("sudo", ["bash", join(PARTS, "firewall.sh"), "diagnose"], { encoding: "utf8", timeout: 120_000 });
      note(`$ firewall.sh diagnose\n${now.stdout}${now.stderr}`);
    }
  });

let evidence = "";
test.beforeEach(({}, info) => {
  test.setTimeout(420_000);
  // It installs firewalls and an account, so it runs only on a machine GitHub throws away.
  expect(process.env.RUNNER_ENVIRONMENT).toBe("github-hosted");
  evidence = info.outputPath("evidence");
  mkdirSync(evidence, { recursive: true });
  steps = [];
  log = join(evidence, `${info.title.split(":")[0]}.txt`);
  root("setup");
  HERE = execFileSync("tailscale", ["ip", "-4"], { encoding: "utf8" }).trim();
  note(`this computer's Tailscale address: ${HERE}`);
});
test.afterEach(() => root("off"));

scenario("no-password-prompt: the look under the policy Ubuntu ships", async () => {
  const work = "/tmp/real-firewall-door";
  cpSync(PARTS, work, { recursive: true });
  copyFileSync(process.execPath, join(work, "node"));
  const esbuild = globSync("node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild").sort().at(-1) ?? "";
  const bundle = (name: string) =>
    execFileSync(esbuild, [`${PARTS}/look.ts`, "--bundle", "--platform=node", "--format=cjs", `--outfile=${join(work, name)}`, "--tsconfig=tsconfig.json", `--alias:@shared=${process.cwd()}/src/shared`, "--log-level=error"], { stdio: "inherit" });
  bundle("now.cjs");
  execFileSync("git", ["apply", "-R", `${PARTS}/before-the-fix.patch`]);
  try {
    bundle("before.cjs");
  } finally {
    execFileSync("git", ["apply", `${PARTS}/before-the-fix.patch`]);
  }
  execFileSync("chmod", ["-R", "a+rX", work]);
  root("shipped-policy");
  const ran = spawnSync("sudo", ["systemd-run", "--quiet", "--wait", "--pipe", "--collect", "-p", "User=person", "-p", "PAMName=login", "bash", join(work, "session.sh"), work], { encoding: "utf8", timeout: 120_000 });
  note(`in a login session:\n${ran.stdout}${ran.stderr}`.trimEnd());
  const looks = ran.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  const closed = { connection: { name: "firewalld", port: CONNECTION }, browsers: { name: "firewalld", port: DOOR } };
  expect(looks).toEqual([
    { look: "before", prompts: 2, said: expect.objectContaining(closed) },
    { look: "now", prompts: 0, said: expect.objectContaining(closed) },
  ]);
});

scenario("firewalld-door-port-closed: the link in another device's browser", async () => {
  root("firewalld", String(CONNECTION));
  const launched = await home();
  try {
    const { page } = launched;
    await openDevices(page);
    await expect(page.locator("[data-browsers]")).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(await said(page, "address")).toEqual([]);

    const { panel, there } = await openLink(page);
    const [notice, ...more] = await said(page, "panel");
    const way = `sudo firewall-cmd --permanent --add-port=${DOOR}/tcp && sudo firewall-cmd --reload`;
    expect([notice, more]).toEqual([[ONLY_BROWSERS, way], []]);
    expect(await said(page, "address")).toEqual([]);
    await regionShot(panel, join(evidence, "1-notice.png"));

    expect(dial(DOOR)).toBe("000");
    expect(openThere(there, join(evidence, "unused.png")).reached).toBe(false);
    runCommand(notice?.[1] ?? "");
    expect(dial(DOOR)).toBe("200");
    expect(openThere(there, join(evidence, "2-other-device.png"))).toMatchObject({ reached: true, status: 200 });
    await expect(page.locator("[data-browser-row]")).toHaveCount(1, { timeout: 60_000 });
    note("the first mate lists the other device's browser as paired");

    await readAgain(page);
    expect(await said(page, "address")).toEqual([]);
    expect(await said(page, "panel")).toEqual([]);
    await page.locator("[data-browser-row]").evaluate((row) => row.scrollIntoView({ block: "end" }));
    await windowShot(page, join(evidence, "3-after-the-command.png"));
  } finally {
    await launched.close();
  }
});

scenario("ufw-on-tailscale-rules-on: browsers get in, and nothing is said of them", async () => {
  root("ufw");
  root("rules", "on");
  const launched = await home();
  try {
    const { page } = launched;
    await openDevices(page);
    const computers = [[ONLY_COMPUTERS, `sudo ufw allow ${CONNECTION}/tcp`]];
    await expect(page.locator('[data-device-firewall][data-under="address"]')).toBeVisible({ timeout: 20_000 });
    expect(await said(page, "address")).toEqual(computers);
    const { panel, there } = await openLink(page, false);
    expect(await said(page, "panel")).toEqual([]);
    expect(await said(page, "address")).toEqual(computers);
    await regionShot(panel, join(evidence, "1-no-notice.png"));

    expect(dial(DOOR)).toBe("200");
    expect(openThere(there, join(evidence, "2-other-device.png"))).toMatchObject({ reached: true, status: 200 });
    await expect(page.locator("[data-browser-row]")).toHaveCount(1, { timeout: 60_000 });
    note("the first mate lists the other device's browser as paired, with no command run");

    // The same computer once its person turns Tailscale's rules off: ufw now judges the browser's traffic.
    root("rules", "off");
    expect(dial(DOOR)).toBe("000");
    await readAgain(page);
    expect(await said(page, "address")).toEqual([[BOTH, `sudo ufw allow ${CONNECTION},${DOOR}/tcp`]]);
    await page.locator("[data-browser-row]").evaluate((row) => row.scrollIntoView({ block: "end" }));
    await windowShot(page, join(evidence, "3-rules-turned-off.png"));
  } finally {
    await launched.close();
  }
});

async function pairHere(page: Page, link: string): Promise<Browser> {
  const browser = await chromium.launch();
  const tab = await browser.newPage();
  await tab.goto(link);
  await expect(page.locator("[data-browser-row]")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator("[data-browser-panel]")).toHaveCount(0);
  await page.waitForTimeout(3_000);
  return browser;
}

/** The test app listens for other computers on loopback alone, so a plain listener holds their port. */
async function listenAtConnection(): Promise<ChildProcess> {
  const server = spawn(
    process.execPath,
    ["-e", `require("node:http").createServer((q, a) => a.end("here")).listen(${CONNECTION}, "${HERE}", () => console.log("listening"))`],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((done, fail) => {
    server.stdout?.once("data", () => done());
    server.once("exit", (code) => fail(new Error(`the plain listener ended with ${code}`)));
  });
  return server;
}

for (const each of [
  {
    title: "firewalld-both-ports-closed: one command for both",
    start: () => root("firewalld"),
    beforeALink: [[ONLY_COMPUTERS, `sudo firewall-cmd --permanent --add-port=${CONNECTION}/tcp && sudo firewall-cmd --reload`]],
    inThePanel: [[ONLY_BROWSERS, `sudo firewall-cmd --permanent --add-port=${DOOR}/tcp && sudo firewall-cmd --reload`]],
    way: `sudo firewall-cmd --permanent --add-port=${CONNECTION}/tcp --add-port=${DOOR}/tcp && sudo firewall-cmd --reload`,
    connectionBefore: "000",
    stays: false,
  },
  {
    title: "ufw-on: with Tailscale's own rules off, one command and a notice that stays",
    start: () => {
      root("ufw", String(CONNECTION));
      root("rules", "off");
    },
    beforeALink: [[ONLY_COMPUTERS, `sudo ufw allow ${CONNECTION}/tcp`]],
    inThePanel: [[ONLY_BROWSERS, `sudo ufw allow ${DOOR}/tcp`]],
    way: `sudo ufw allow ${CONNECTION},${DOOR}/tcp`,
    connectionBefore: "200",
    stays: true,
  },
])
  scenario(each.title, async () => {
    each.start();
    const listening = await listenAtConnection();
    const launched = await home();
    let browser: Browser | undefined;
    try {
      const { page } = launched;
      await openDevices(page);
      await expect(page.locator('[data-device-firewall][data-under="address"]')).toBeVisible({ timeout: 20_000 });
      expect(await said(page, "address")).toEqual(each.beforeALink);
      const { here } = await openLink(page);
      expect(await said(page, "panel")).toEqual(each.inThePanel);
      expect(await said(page, "address")).toEqual(each.beforeALink);

      browser = await pairHere(page, here);
      const notices = await said(page, "address");
      expect(notices).toEqual([[BOTH, each.way]]);
      await page.locator("[data-browser-row]").evaluate((row) => row.scrollIntoView({ block: "end" }));
      await windowShot(page, join(evidence, "1-notice.png"));

      expect(dial(CONNECTION)).toBe(each.connectionBefore);
      expect(dial(DOOR)).toBe("000");
      runCommand(notices[0]?.[1] ?? "");
      expect(dial(CONNECTION)).toBe("200");
      expect(dial(DOOR)).toBe("200");

      await readAgain(page);
      expect(await said(page, "address")).toEqual(each.stays ? [[BOTH, each.way]] : []);
      await page.locator("[data-browser-row]").evaluate((row) => row.scrollIntoView({ block: "end" }));
      await windowShot(page, join(evidence, "2-after-the-command.png"));
    } finally {
      await browser?.close();
      await launched.close();
      listening.removeAllListeners("exit");
      listening.kill();
    }
  });

test("every scenario above held", () => expect(failed).toEqual([]));
