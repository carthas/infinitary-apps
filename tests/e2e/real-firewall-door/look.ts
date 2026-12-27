import { tailscaleAppCommand, tailscaleRulesOff } from "../../../src/core/browsers/tailscaleApp";
import { ownBrowserFirewallLook, ownFirewallLook } from "../../../src/core/devices/firewall";
import { BROWSER_DOOR_PORT } from "../../../src/shared/browsers";
import { browserFirewallWords, firewallWords } from "../../../src/shared/devices";
async function main() {
  const rulesOff = async () => tailscaleRulesOff(await tailscaleAppCommand(true));
  const connection = (await ownFirewallLook()?.()) ?? null;
  const browsers = (await ownBrowserFirewallLook()?.(BROWSER_DOOR_PORT, rulesOff)) ?? null;
  const words = connection ? firewallWords(connection, browsers ?? undefined) : browsers ? browserFirewallWords(browsers) : null;
  console.log(JSON.stringify({ connection, browsers, words }));
}
void main();
