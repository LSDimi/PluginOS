/* eslint-disable no-console -- CLI module emits user-facing stdout messages */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { createInterface } from "node:readline/promises";
import { installBridge, npmInstallHint, type InstallResult } from "./install.js";
import {
  classifyEntry,
  entrySnippet,
  newEntry,
  readMcpConfig,
  withSpec,
  writeMcpConfig,
} from "./agents/mcp-config.js";
import { bridgeManifestPath, bridgeTargetDir } from "../bridge-paths.js";
import { getPackageVersion } from "../version.js";

/** Everything `pluginos setup` touches outside its own logic, injectable for tests. */
export interface SetupEnv {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  /** The running node; decides the npx command written for GUI agents. */
  execPath: string;
  /** System applications folder (macOS `/Applications`). */
  applicationsDir: string;
  isTTY: boolean;
  /** Ask a yes/no question; Enter means yes. */
  ask(question: string): Promise<boolean>;
  /**
   * Run a helper program (Finder reveal, clipboard). Rejects when it cannot
   * start or fails. `verbatim` passes args unquoted (Windows explorer.exe).
   */
  run(cmd: string, args: string[], input?: string, opts?: { verbatim: boolean }): Promise<void>;
  log(line: string): void;
  installBridge(): Promise<InstallResult>;
}

export type AgentId = "cursor" | "claude-desktop" | "claude-code";

export interface DetectedAgent {
  id: AgentId;
  name: string;
  /** The MCP config file setup writes (absent for Claude Code, which uses /plugin). */
  configPath?: string;
}

const CLAUDE_CODE_COMMANDS = [
  "/plugin marketplace add LSDimi/pluginos",
  "/plugin install pluginos",
];

function pathFor(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

export function cursorConfigPath(platform: NodeJS.Platform, home: string): string {
  return pathFor(platform).join(home, ".cursor", "mcp.json");
}

/** Claude Desktop's config file, or null where Claude Desktop does not run. */
export function claudeDesktopConfigPath(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv
): string | null {
  if (platform === "darwin") {
    return posix.join(
      home,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json"
    );
  }
  if (platform === "win32") {
    const appData = env.APPDATA ?? win32.join(home, "AppData", "Roaming");
    return win32.join(appData, "Claude", "claude_desktop_config.json");
  }
  return null;
}

/** Where the Claude Desktop app itself lives (it may run before writing its config). */
export function claudeDesktopAppPaths(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  applicationsDir: string
): string[] {
  if (platform === "darwin") {
    return [
      posix.join(applicationsDir, "Claude.app"),
      posix.join(home, "Applications", "Claude.app"),
    ];
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA ?? win32.join(home, "AppData", "Local");
    return [win32.join(local, "AnthropicClaude")];
  }
  return [];
}

/**
 * Whether Claude Desktop has a PluginOS extension (.dxt/.mcpb) installed:
 * a folder under `Claude Extensions` named like pluginos, or whose
 * manifest.json is named pluginos. Only `isEnabled` of its settings is read.
 */
export async function findClaudeExtension(
  desktopDir: string,
  platform: NodeJS.Platform
): Promise<{ enabled: boolean } | null> {
  const p = pathFor(platform);
  const extDir = p.join(desktopDir, "Claude Extensions");
  let names: string[];
  try {
    names = await readdir(extDir);
  } catch {
    return null;
  }
  const readJson = async (file: string): Promise<Record<string, unknown> | null> => {
    try {
      const v: unknown = JSON.parse(await readFile(file, "utf-8"));
      return typeof v === "object" && v !== null && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  for (const name of names) {
    let match = /pluginos/i.test(name);
    if (!match) {
      const manifest = await readJson(p.join(extDir, name, "manifest.json"));
      match = typeof manifest?.name === "string" && /^pluginos$/i.test(manifest.name);
    }
    if (!match) continue;
    const settings = await readJson(
      p.join(desktopDir, "Claude Extensions Settings", `${name}.json`)
    );
    return { enabled: settings?.isEnabled !== false };
  }
  return null;
}

/** True when `name` is an executable file on PATH (no process is spawned). */
export function hasCommand(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): boolean {
  const p = pathFor(platform);
  const dirs = (env.PATH ?? env.Path ?? "").split(p.delimiter).filter(Boolean);
  const exts =
    platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)]
      : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (statSync(p.join(dir, name + ext)).isFile()) return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export function detectAgents(
  e: Pick<SetupEnv, "platform" | "home" | "env" | "applicationsDir">
): DetectedAgent[] {
  const found: DetectedAgent[] = [];
  const p = pathFor(e.platform);
  if (existsSync(p.join(e.home, ".cursor"))) {
    found.push({ id: "cursor", name: "Cursor", configPath: cursorConfigPath(e.platform, e.home) });
  }
  const desktop = claudeDesktopConfigPath(e.platform, e.home, e.env);
  const desktopApp = claudeDesktopAppPaths(e.platform, e.home, e.env, e.applicationsDir).some((a) =>
    existsSync(a)
  );
  if (desktop && (existsSync(desktop) || desktopApp)) {
    found.push({ id: "claude-desktop", name: "Claude Desktop", configPath: desktop });
  }
  if (hasCommand("claude", e.env, e.platform)) {
    found.push({ id: "claude-code", name: "Claude Code" });
  }
  return found;
}

/**
 * Show the manifest in the file manager and put its path on the clipboard.
 * Each step fails on its own and never throws.
 */
export async function revealAndCopy(
  manifestPath: string,
  platform: NodeJS.Platform,
  run: SetupEnv["run"]
): Promise<{ revealed: boolean; copied: boolean }> {
  let reveal: [string, string[], { verbatim: boolean } | undefined] | null = null;
  let copy: string | null = null;
  if (platform === "darwin") {
    reveal = ["open", ["-R", manifestPath], undefined];
    copy = "pbcopy";
  } else if (platform === "win32") {
    // explorer.exe parses its own command line: `/select,"C:\a b\manifest.json"`
    // must reach it as is, so it is passed verbatim instead of Node-quoted.
    reveal = ["explorer.exe", [`/select,"${manifestPath}"`], { verbatim: true }];
    copy = "clip";
  }
  const attempt = async (fn: () => Promise<void>): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch {
      return false;
    }
  };
  const revealed = reveal
    ? await attempt(() => run(reveal[0], reveal[1], undefined, reveal[2]))
    : false;
  const copied = copy ? await attempt(() => run(copy, [], manifestPath)) : false;
  return { revealed, copied };
}

export function defaultRun(
  cmd: string,
  args: string[],
  input?: string,
  opts?: { verbatim: boolean }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: [input === undefined ? "ignore" : "pipe", "ignore", "ignore"],
      windowsHide: true,
      windowsVerbatimArguments: opts?.verbatim === true,
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${cmd} timed out`));
    }, 5000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // explorer.exe exits 1 even when it opened the window.
      if (code === 0 || cmd === "explorer.exe") resolve();
      else reject(new Error(`${cmd} exited with ${code}`));
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

async function defaultAsk(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} `)).trim().toLowerCase();
    return answer === "" || answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

function defaultEnv(): SetupEnv {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    execPath: process.execPath,
    applicationsDir: "/Applications",
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: defaultAsk,
    run: defaultRun,
    log: (line) => console.log(line),
    installBridge: () => installBridge(),
  };
}

/** Add or update the pluginos entry in one agent's config. False when it failed. */
async function configureAgent(
  agent: DetectedAgent,
  e: SetupEnv,
  yes: boolean,
  wrote: string[] = []
): Promise<boolean> {
  const version = getPackageVersion();
  const configPath = agent.configPath as string;
  const fresh = newEntry(version, e.execPath, e.platform);

  if (agent.id === "claude-desktop") {
    const ext = await findClaudeExtension(pathFor(e.platform).dirname(configPath), e.platform);
    if (ext) {
      e.log(
        ext.enabled
          ? `  ✓ Claude Desktop already runs PluginOS through its extension; not adding a second server.`
          : `  Claude Desktop has the PluginOS extension installed but turned off: turn it on in Settings > Extensions (not adding a second server).`
      );
      return true;
    }
  }

  const config = await readMcpConfig(configPath);
  if (config.kind === "invalid") {
    e.log(`  ✗ ${agent.name}: ${config.message}`);
    if (config.comments) {
      e.log(`    ${configPath}`);
      for (const line of entrySnippet(fresh).split("\n")) e.log(`    ${line}`);
    }
    return false;
  }
  const data = config.kind === "ok" ? config.data : {};
  const servers = config.kind === "ok" ? config.servers : {};
  const existing = servers.pluginos;
  const state = classifyEntry(existing, version);

  switch (state.kind) {
    case "same":
      e.log(`  ✓ ${agent.name} already has PluginOS ${version}.`);
      return true;
    case "newer":
      e.log(`  ✓ ${agent.name} runs ${state.spec}, newer than this ${version}; left as it is.`);
      return true;
    case "channel":
      e.log(`  ✓ ${agent.name} runs ${state.spec} (not pinned to a version); left as it is.`);
      return true;
    case "custom":
      e.log(`  ✓ ${agent.name} already has a custom PluginOS entry; left as it is.`);
      return true;
    case "unrecognised":
      e.log(
        `  ${agent.name} runs ${state.spec} in a form setup can't edit safely. To update it, change ${state.spec} to pluginos@${version} in ${configPath}.`
      );
      return true;
    default:
      break;
  }

  const updating = state.kind === "older";
  const entry =
    state.kind === "older"
      ? withSpec(existing as Record<string, unknown>, state.argIndex, version)
      : fresh;
  if (state.kind === "older") e.log(`  ${agent.name} runs ${state.spec}; this is ${version}.`);
  const question = updating
    ? `Update PluginOS in ${agent.name} to ${version}? [Y/n]`
    : `Add PluginOS to ${agent.name}? [Y/n]`;

  let go = yes;
  if (!yes) {
    if (!e.isTTY) {
      e.log(
        `  ${updating ? `Would update PluginOS in ${agent.name} to ${version}` : `Would add PluginOS to ${agent.name}`} (${configPath}). Re-run with --yes to write it.`
      );
      return true;
    }
    go = await e.ask(question);
  }
  if (!go) {
    e.log(`  – Skipped ${agent.name}.`);
    return true;
  }

  try {
    await writeMcpConfig(configPath, { ...data, mcpServers: { ...servers, pluginos: entry } });
  } catch (err) {
    e.log(`  ✗ ${agent.name}: could not write ${configPath}: ${(err as Error).message}`);
    return false;
  }
  e.log(`  ✓ ${updating ? "Updated" : "Added"} PluginOS in ${agent.name} (${configPath}).`);
  wrote.push(agent.name);
  return true;
}

/**
 * The closing block: everything left to do, in order. An app whose config was
 * just written only loads PluginOS after a full restart, so that comes first.
 */
export function nextSteps(
  manifestPath: string,
  platform: NodeJS.Platform,
  done: { revealed: boolean; copied: boolean },
  restart: string[]
): string[] {
  const lines = ["Next steps"];
  let n = 0;
  const step = (text: string, ...more: string[]) => {
    lines.push(`  ${++n}. ${text}`);
    for (const m of more) lines.push(`     ${m}`);
  };
  if (restart.length > 0) {
    const names = restart.join(" and ");
    step(
      `Quit ${names} completely and open ${restart.length > 1 ? "them" : "it"} again${platform === "darwin" ? " (⌘Q)" : ""}, so PluginOS loads.`
    );
  }
  const pick: string[] = [];
  if (platform === "darwin") {
    if (done.revealed) {
      pick.push(
        "Finder is open on it: drag manifest.json from the Finder window into Figma's file window, then Open."
      );
    }
    pick.push(
      done.copied
        ? "Or press ⌘⇧G in that window, paste (the path is already copied), Open."
        : `Or press ⌘⇧G in that window, paste this path, Open: ${manifestPath}`
    );
  } else if (platform === "win32") {
    pick.push(
      done.copied
        ? "Paste into the File name box (the path is already copied), Open."
        : `Paste this path into the File name box, Open: ${manifestPath}`
    );
  } else {
    pick.push(`Choose this file, Open: ${manifestPath}`);
  }
  step(
    "In Figma desktop, open a file you can edit and choose Plugins → Development → Import plugin from manifest…",
    ...pick
  );
  step('Run Plugins → Development → PluginOS Bridge and wait for "Connected".');
  step(
    'Ask your AI app about the file, e.g. "Give me an overview of this Figma file."',
    'When it asks to use PluginOS, choose "Always allow" so it doesn\'t ask again at every step.'
  );
  lines.push("You only import once; updates arrive on their own.");
  return lines;
}

/** `pluginos setup`: bridge files, agent configs, then the one-time Figma import. */
export async function runSetup(args: string[], overrides: Partial<SetupEnv> = {}): Promise<number> {
  const e: SetupEnv = { ...defaultEnv(), ...overrides };
  const yes = args.includes("--yes") || args.includes("-y");
  let ok = true;

  e.log(`PluginOS setup (${getPackageVersion()})`);
  e.log("");

  const bridge = await e.installBridge();
  if (!bridge.ok) {
    e.log(`✗ Could not install the Figma bridge files: ${bridge.error}`);
    e.log(`Try: ${npmInstallHint()}`);
    return 1;
  }
  e.log(
    `✓ Figma bridge files ${bridge.action === "updated" ? "updated" : "installed"} (${bridge.version}): ${bridgeTargetDir(e.home, e.platform)}`
  );
  e.log("");

  const agents = detectAgents(e);
  const restart: string[] = [];
  if (agents.length === 0) {
    e.log("No supported agent found (Cursor, Claude Desktop, Claude Code).");
    e.log("For another MCP agent, run: npx pluginos install --with-agent generic");
  } else {
    e.log("Agents on this computer:");
    for (const agent of agents) {
      if (agent.id === "claude-code") {
        e.log("  Claude Code: run these two commands inside Claude Code:");
        for (const c of CLAUDE_CODE_COMMANDS) e.log(`    ${c}`);
        continue;
      }
      if (!(await configureAgent(agent, e, yes, restart))) ok = false;
    }
  }
  e.log("");

  const manifestPath = bridgeManifestPath(e.home, e.platform);
  const done = await revealAndCopy(manifestPath, e.platform, e.run);
  e.log(`Plugin manifest: ${manifestPath}`);
  if (done.revealed) {
    e.log(e.platform === "win32" ? "(Opened the folder in Explorer.)" : "(Shown in Finder.)");
  }
  e.log("");
  for (const line of nextSteps(manifestPath, e.platform, done, restart)) e.log(line);
  e.log("");
  e.log("Check it: npx pluginos doctor");
  return ok ? 0 : 1;
}
