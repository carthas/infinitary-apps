// device.mjs <link> <address> <picture>: the other device's browser, on its own network, opening the link.
import { chromium } from "@playwright/test";
const [link, address, picture] = process.argv.slice(2);
const browser = await chromium.launch({
  // The stand-in Tailscale app's certificate is signed by nobody, and its name is in no DNS.
  args: ["--ignore-certificate-errors", `--host-resolver-rules=MAP ${new URL(link).hostname} ${address}`],
  // A test run hands its children a proxy nothing answers. Headless Chromium on Linux reads it from the environment and
  // knows no --no-proxy-server, so the browser starts without it.
  env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_proxy$/i.test(name))),
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
try {
  const answer = await page.goto(link, { timeout: 10_000 });
  // The first mate's own window, which the door serves only once this browser is paired.
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor({ timeout: 45_000 });
  console.log(JSON.stringify({ reached: true, status: answer?.status(), title: await page.title() }));
  await page.screenshot({ path: picture });
} catch (error) {
  const words = await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "");
  console.log(JSON.stringify({ reached: false, why: String(error.message).split("\n")[0], shows: words.slice(0, 300) }));
}
await browser.close();
process.exit(0);
