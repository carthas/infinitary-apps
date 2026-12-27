import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  type Options,
  query,
  resolveSettings,
  type SDKUserMessage,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codingSpec } from "../../../tests/helpers/codingSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seatSpec } from "../../../tests/helpers/seatSession";
import { claudeSearchSpec } from "../search/claudeSearch";
import { questionSessionSpec } from "../session/questionSession";
import { LOCAL_MACHINE_ID } from "../session/session";
import {
  accessFlagSettings,
  assertClaudeWorkSettings,
  type ClaudeAccessSettings,
  type ResolveClaudeSettings,
  readClaudeAccess,
  readClaudeBedrockSetup,
  readClaudeWorkSettings,
} from "./claudeAccess";
import { withIdleClaudeQuery } from "./claudeIdleQuery";
import { claudeSessionOptions } from "./claudeSessionOptions";

const on = vi.hoisted(() => ({ platform: process.platform as NodeJS.Platform }));
vi.mock("../platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform")>()),
  hostPlatform: () => on.platform,
}));

/**
 * What Infinitary reads of the Claude access an organization or the person
 * set up for Claude Code (INF-3449, the captain's words: "accept the
 * company's setup first" and, of the person's own settings, "Yes. Take the
 * gateway address and token command from the person's own Claude settings
 * too"). The reader is the client library's own, over a scratch Claude
 * folder holding the person's settings file the way Claude Code writes it.
 * The organization's tier is the library's server-managed payload, which it
 * merges into the same policy tier as the installed file: writing that
 * file needs administrator rights.
 */

/** A scratch Claude folder whose user settings file holds `settings`. */
function personalSettings(settings: Record<string, unknown>): void {
  const dir = scratchDir("infinitary-claude-access-");
  writeFileSync(join(dir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  vi.stubEnv("CLAUDE_CONFIG_DIR", dir);
}

/**
 * The library's reader seeing only what a case planted: the scratch user
 * settings file and, when given, an organization's settings in its policy
 * tier (the library files that payload as a managed tier from `remote`). A
 * policy tier this computer's own organization installed stays out, so the
 * cases read the same on a managed computer.
 */
function planted(organization?: Record<string, unknown>): ResolveClaudeSettings {
  return async (options) => {
    const resolved = await resolveSettings({
      ...options,
      ...(organization ? { serverManagedSettings: organization } : {}),
    });
    return {
      ...resolved,
      sources: resolved.sources.filter(
        (tier) =>
          tier.source === "user" ||
          (organization !== undefined &&
            tier.source === "managed" &&
            tier.policyOrigin === "remote"),
      ),
    };
  };
}

function withOrganization(settings: Record<string, unknown>): ResolveClaudeSettings {
  return planted(settings);
}

/** A person's own settings as a gateway user writes them, with keys the app must leave alone. */
const OWN_GATEWAY = {
  apiKeyHelper: "~/bin/gateway-token --profile work",
  env: { ANTHROPIC_BASE_URL: "https://llm-gateway.example.com", DISABLE_TELEMETRY: "1" },
  model: "opus",
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "audit" }] }] },
  permissions: { allow: ["Bash(rm:*)"] },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Claude access set up for Claude Code", () => {
  it("takes the token command and address from the person's own settings, and nothing else", async () => {
    personalSettings(OWN_GATEWAY);
    const read = await readClaudeAccess(planted());
    expect(read.access?.source).toBe("claude-settings");
    expect(accessFlagSettings(read)).toEqual({
      apiKeyHelper: "~/bin/gateway-token --profile work",
      env: { ANTHROPIC_BASE_URL: "https://llm-gateway.example.com" },
    });
  });

  it("names the organization when its tier sets a token command, over the person's own", async () => {
    personalSettings(OWN_GATEWAY);
    const read = await readClaudeAccess(
      withOrganization({
        apiKeyHelper: "/opt/corp/bin/claude-token",
        env: { ANTHROPIC_BASE_URL: "https://claude.corp.example.com" },
      }),
    );
    expect(read.access?.source).toBe("organization");
    // The person's own keys still reach the client, which ranks the
    // organization's tier above them, so its own command and address win.
    expect(accessFlagSettings(read).apiKeyHelper).toBe("~/bin/gateway-token --profile work");
  });

  it("accepts an organization's setup when the person has no Claude settings at all", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", scratchDir("infinitary-claude-access-empty-"));
    const read = await readClaudeAccess(
      withOrganization({ apiKeyHelper: "/opt/corp/bin/claude-token" }),
    );
    expect(read.access?.source).toBe("organization");
    expect(accessFlagSettings(read)).toEqual({});
  });

  it("finds no access when no tier sets a token command", async () => {
    personalSettings({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" }, model: "opus" });
    const read = await readClaudeAccess(planted());
    expect(read.access).toBeUndefined();
    // An address alone still reaches sessions, as it reaches Claude Code,
    // and the row names whose address the subscription's requests go to,
    // as the captain chose an account's row to say where its access comes
    // from.
    expect(accessFlagSettings(read)).toEqual({
      env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" },
    });
    expect(read.gateway).toBe("claude-settings");
  });

  it("names the organization's address over the person's when neither sets a token command", async () => {
    personalSettings({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } });
    const read = await readClaudeAccess(
      withOrganization({ env: { ANTHROPIC_BASE_URL: "https://claude.corp.example.com" } }),
    );
    expect(read.access).toBeUndefined();
    expect(read.gateway).toBe("organization");
  });

  it("names no address when a token command is set, since the access already says where", async () => {
    personalSettings(OWN_GATEWAY);
    expect((await readClaudeAccess(planted())).gateway).toBeUndefined();
  });

  it("calls a changed token command a different access", async () => {
    personalSettings(OWN_GATEWAY);
    const before = await readClaudeAccess(planted());
    personalSettings({ ...OWN_GATEWAY, apiKeyHelper: "~/bin/other-token" });
    const after = await readClaudeAccess(planted());
    expect(after.access?.digest).not.toBe(before.access?.digest);
  });

  it("reads as no access when the settings cannot be read", async () => {
    const read = await readClaudeAccess(async () => {
      throw new Error("plutil failed");
    });
    expect(read).toEqual({});
  });
});

it("blocks managed Bedrock and unreadable policy at the shared Claude work boundary (INF-4973)", async () => {
  await expect(
    assertClaudeWorkSettings(planted({ env: { CLAUDE_CODE_USE_BEDROCK: "1" } })),
  ).rejects.toThrow("send work to Amazon Bedrock");
  await expect(
    assertClaudeWorkSettings(async () => {
      throw new Error("unreadable");
    }),
  ).rejects.toThrow("could not confirm");
  await expect(assertClaudeWorkSettings(planted())).resolves.toBeUndefined();
});

// INF-12340's reproduction of #877: the client applies its organization's server-managed
// policy from its own copy in the account's folder, which the library's reader leaves
// unread, so the policy read before each start hands that copy over.
it("reads the organization's policy from the account's own copy, and a copy the client cannot read as none", async () => {
  const copy = (text?: string) => {
    const dir = scratchDir("infinitary-claude-remote-copy-");
    if (text !== undefined) writeFileSync(join(dir, "remote-settings.json"), text);
    return dir;
  };
  const read = (dir: string) => readClaudeWorkSettings(resolveSettings, dir);
  await expect(
    read(copy(JSON.stringify({ permissions: { disableBypassPermissionsMode: "disable" } }))),
  ).resolves.toMatchObject({ bypassOff: true, autoOff: false });
  // What this computer's own policy tier says, whatever it holds.
  const none = await read(copy());
  for (const unreadable of ["{ not json", "[]", "null"])
    await expect(read(copy(unreadable)), unreadable).resolves.toEqual(none);
});

/**
 * The approved Bedrock plan's extra: a Bedrock sign-in starts from the
 * address, region and profile Claude Code's Bedrock settings name, and
 * whether they skip AWS auth, read from the organization's tier and the
 * person's own, and never a key.
 */
describe("Claude Code's Amazon Bedrock settings", () => {
  const OWN_BEDROCK = {
    env: {
      CLAUDE_CODE_USE_BEDROCK: "1",
      ANTHROPIC_BEDROCK_BASE_URL: "https://bedrock.example.com",
      AWS_REGION: "us-east-1",
      AWS_PROFILE: "work",
      AWS_BEARER_TOKEN_BEDROCK: "disposable-settings-key",
      AWS_ACCESS_KEY_ID: "AKIDSETTINGS",
      AWS_SECRET_ACCESS_KEY: "disposable-settings-secret",
    },
  };

  it("takes the address, region and profile from the person's own settings, and never a key", async () => {
    personalSettings(OWN_BEDROCK);
    expect(await readClaudeBedrockSetup(planted())).toEqual({
      source: "claude-settings",
      address: "https://bedrock.example.com",
      region: "us-east-1",
      profile: "work",
    });
  });

  it("lets the organization's values win, naming it only when every filled value is its own", async () => {
    personalSettings(OWN_BEDROCK);
    const setup = await readClaudeBedrockSetup(
      withOrganization({
        env: {
          CLAUDE_CODE_USE_BEDROCK: "true",
          ANTHROPIC_BEDROCK_BASE_URL: "https://llm.corp.example",
          CLAUDE_CODE_SKIP_BEDROCK_AUTH: "1",
        },
      }),
    );
    // The region and profile came from the person's own file, so the organization is not credited.
    expect(setup).toEqual({
      source: "claude-settings",
      address: "https://llm.corp.example",
      region: "us-east-1",
      profile: "work",
      skipAuth: true,
    });
    personalSettings({});
    expect(
      await readClaudeBedrockSetup(
        withOrganization({
          env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1" },
        }),
      ),
    ).toEqual({ source: "organization", region: "eu-west-1" });
  });

  it("reads nothing when no tier turns Bedrock on, or the settings cannot be read", async () => {
    personalSettings({ env: { ...OWN_BEDROCK.env, CLAUDE_CODE_USE_BEDROCK: "0" } });
    expect(await readClaudeBedrockSetup(planted())).toBeUndefined();
    expect(
      await readClaudeBedrockSetup(async () => {
        throw new Error("plutil failed");
      }),
    ).toBeUndefined();
  });
});

/**
 * INF-19683 and INF-19705: the token command, address and gateway headers a
 * person set reach every client the app starts in its environment, and the
 * flag settings hold only the line that runs the command from there; on
 * Windows they hold the command.
 *
 * Bounded check on the client library's own start of a client: every kind of
 * session, every permission mode one can ask for, every mix of the three
 * keys, a Mac, Linux and Windows, and an app environment with and without
 * headers of its own. The header texts are the forms Claude Code reads, one
 * header to a line.
 */
describe("the person's Claude Code access as a client starts", () => {
  const COMMANDS = [
    undefined,
    "~/bin/gateway-token --profile work-7f3a",
    'GATEWAY_KEY="made-up-7f3a" \\\n  ~/bin/gateway-token | tr -d "\\n"',
  ];
  const ADDRESSES = [undefined, "https://llm-gateway.example.com/team-7f3a"];
  const HEADERS = [
    undefined,
    "X-Team-Id: platform-7f3a",
    "X-Gateway-Key: made-up-key-7f3a\nX-Team-Id: platform-7f3a",
    'X-Route: {"tier": "gold-7f3a"}\r\nX-Note: caf\u00e9 "7f3a"',
  ];
  const APP_HEADERS = "X-Team-Id: from-the-launch";
  const PLATFORMS = ["darwin", "linux", "win32"] as const;

  afterEach(() => {
    on.platform = process.platform;
  });

  const ACCESSES: ClaudeAccessSettings[] = COMMANDS.flatMap((apiKeyHelper) =>
    ADDRESSES.flatMap((ANTHROPIC_BASE_URL) =>
      HEADERS.map((ANTHROPIC_CUSTOM_HEADERS) => {
        const env = {
          ...(ANTHROPIC_BASE_URL ? { ANTHROPIC_BASE_URL } : {}),
          ...(ANTHROPIC_CUSTOM_HEADERS ? { ANTHROPIC_CUSTOM_HEADERS } : {}),
        };
        return {
          ...(apiKeyHelper ? { apiKeyHelper } : {}),
          ...(Object.keys(env).length > 0 ? { env } : {}),
        };
      }),
    ),
  );

  /** What the client library asks to start for `options`; the stand-in runs nothing. */
  function startOf(options: Options): SpawnOptions {
    const starts: SpawnOptions[] = [];
    const session = query({
      prompt: (async function* (): AsyncGenerator<SDKUserMessage> {})(),
      options: {
        ...options,
        spawnClaudeCodeProcess: (start) => {
          starts.push(start);
          return Object.assign(new EventEmitter(), {
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            killed: false,
            exitCode: 0,
            kill: () => true,
          }) as SpawnedProcess;
        },
      },
    });
    session.close();
    expect(starts).toHaveLength(1);
    return starts[0] as SpawnOptions;
  }

  function expectCarried(start: SpawnOptions, access: ClaudeAccessSettings, app?: string): void {
    const where = JSON.stringify({ access, app, platform: on.platform });
    const command = access.apiKeyHelper;
    const fromEnv = command !== undefined && on.platform !== "win32";
    expect(start.env.ANTHROPIC_CUSTOM_HEADERS, where).toBe(
      access.env?.ANTHROPIC_CUSTOM_HEADERS ?? app,
    );
    expect(start.env.ANTHROPIC_BASE_URL, where).toBe(access.env?.ANTHROPIC_BASE_URL);
    expect(start.env.INFINITARY_CLAUDE_TOKEN_COMMAND, where).toBe(fromEnv ? command : undefined);
    const at = start.args.indexOf("--settings");
    const { apiKeyHelper, ...settings } = at < 0 ? {} : JSON.parse(start.args[at + 1] ?? "");
    expect(apiKeyHelper, where).toBe(fromEnv ? 'eval "$INFINITARY_CLAUDE_TOKEN_COMMAND"' : command);
    expect(settings.env, where).toBeUndefined();
    // Every value above holds this.
    const others = start.args.filter((_, index) => at < 0 || index !== at + 1);
    expect([...others, JSON.stringify(settings)].join("\n"), where).not.toContain("7f3a");
  }

  const binding = { backend: "claude", accountId: "acct_gateway" } as const;
  const model = { provider: "anthropic-claude", id: "claude-haiku-4-5" };
  const attachment = { session: { sessionId: "6f1c1f5e-3c0f-4c0e-9d51-0b7f4a1f2c3d" } };
  const crewmate = codingSpec({ binding, model, cwd: ".", recordDir: "." });

  it.each([
    { kind: "crewmate", spec: crewmate, attachment },
    { kind: "fenced crewmate", spec: { ...crewmate, fenced: true as const }, attachment },
    {
      kind: "first mate",
      spec: seatSpec({ binding, model, cwd: ".", sessionsDir: ".", tools: [] }),
      attachment,
    },
    {
      kind: "question",
      spec: questionSessionSpec({ binding, model, homeDir: ".", instruction: "Pick one." }),
    },
    {
      kind: "web search",
      spec: claudeSearchSpec(
        {
          open: () => Promise.reject(new Error("no session opens here")),
          machine: LOCAL_MACHINE_ID,
          owner: "task-1",
          cwd: "/",
          accountId: binding.accountId,
          model,
        },
        () => {},
      ),
    },
  ])("rides the environment of a $kind session", ({ spec, attachment }) => {
    for (const platform of PLATFORMS) {
      on.platform = platform;
      for (const access of ACCESSES)
        for (const mode of ["bypassPermissions", "auto", "default"] as const)
          for (const app of [undefined, APP_HEADERS])
            expectCarried(
              startOf(
                claudeSessionOptions({
                  spec,
                  env: { PATH: "/usr/bin", ...(app ? { ANTHROPIC_CUSTOM_HEADERS: app } : {}) },
                  executable: "/usr/local/bin/claude",
                  stderr: () => {},
                  access,
                  mode,
                  ...(attachment ? { attachment } : {}),
                }),
              ),
              access,
              app,
            );
    }
  });

  it("rides the environment of the read that lists an account's models", async () => {
    const home = scratchDir("infinitary-claude-access-home-");
    for (const platform of PLATFORMS) {
      on.platform = platform;
      for (const access of ACCESSES)
        for (const app of [undefined, APP_HEADERS]) {
          vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", app);
          let opened: Options | undefined;
          await withIdleClaudeQuery(
            {
              timeoutMs: 5_000,
              timeoutText: "not in time",
              settings: access,
              env: { HOME: home, USERPROFILE: home },
              factory: ({ options }) => {
                opened = options;
                return { close: () => {} };
              },
            },
            async () => {},
          );
          expectCarried(
            startOf({ ...opened, pathToClaudeCodeExecutable: "/usr/local/bin/claude" }),
            access,
            app,
          );
        }
    }
  });

  /**
   * INF-19705: the client lays an address in its own configuration file over
   * its environment and under its flag settings, so the person's address is
   * a flag setting too where that file may set another, and only there.
   *
   * Bounded check: every content below in every place the client keeps that
   * file, with and without a token command, on a Mac, Linux and Windows.
   */
  const ADDRESS = "https://llm-gateway.example.com/team-7f3a";
  const setting = (env: Record<string, unknown>) => JSON.stringify({ numStartups: 3, env });
  it.each([
    { holds: "no file", text: undefined, flag: false },
    { holds: "no variables", text: '{"numStartups":3}', flag: false },
    { holds: "other variables", text: setting({ DISABLE_TELEMETRY: "1" }), flag: false },
    { holds: "this address", text: setting({ ANTHROPIC_BASE_URL: ADDRESS }), flag: false },
    {
      holds: "another address",
      text: setting({ ANTHROPIC_BASE_URL: "https://old-gateway.example.com" }),
      flag: true,
    },
    { holds: "an empty address", text: setting({ ANTHROPIC_BASE_URL: "" }), flag: true },
    { holds: "an address of null", text: setting({ ANTHROPIC_BASE_URL: null }), flag: true },
    { holds: "half a file", text: '{"numStartups":3,"env":{"ANTHROPIC', flag: true },
  ])("holds the address against a configuration file with $holds", async ({ text, flag }) => {
    for (const platform of PLATFORMS) {
      on.platform = platform;
      for (const place of [
        { file: ".claude.json" },
        { file: "account/.claude.json", folder: "account" },
        { file: ".claude/.config.json" },
        { file: "account/.config.json", folder: "account" },
      ])
        for (const apiKeyHelper of COMMANDS) {
          const home = scratchDir("infinitary-claude-access-config-");
          mkdirSync(join(home, ".claude"));
          mkdirSync(join(home, "account"));
          if (text !== undefined) writeFileSync(join(home, place.file), text);
          let opened: Options | undefined;
          await withIdleClaudeQuery(
            {
              timeoutMs: 5_000,
              timeoutText: "not in time",
              settings: {
                ...(apiKeyHelper ? { apiKeyHelper } : {}),
                env: { ANTHROPIC_BASE_URL: ADDRESS },
              },
              ...(place.folder ? { configDir: join(home, place.folder) } : {}),
              env: { HOME: home, USERPROFILE: home },
              factory: ({ options }) => {
                opened = options;
                return { close: () => {} };
              },
            },
            async () => {},
          );
          const start = startOf({
            ...opened,
            pathToClaudeCodeExecutable: "/usr/local/bin/claude",
          });
          const where = JSON.stringify({ platform, place, apiKeyHelper });
          const at = start.args.indexOf("--settings");
          const settings = at < 0 ? {} : JSON.parse(start.args[at + 1] ?? "");
          expect(settings.env, where).toEqual(flag ? { ANTHROPIC_BASE_URL: ADDRESS } : undefined);
          expect(start.env.ANTHROPIC_BASE_URL, where).toBe(ADDRESS);
          if (platform !== "win32" && apiKeyHelper)
            expect(start.args.join("\n"), where).not.toContain("gateway-token");
        }
    }
  });
});
