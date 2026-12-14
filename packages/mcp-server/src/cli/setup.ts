/* eslint-disable no-console -- CLI module emits user-facing stdout messages */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { createInterface } from "node:readline/promises";
import { installBridge, npmInstallHint, type InstallResult } from "./install.js";
import { inspectPluginosEntry, writeCursorMcpConfig } from "./agents/cursor.js";
import { bridgeManifestPath, bridgeTargetDir } from "../bridge-paths.js";
import { getPackageVersion } from "../version.js";

/** Everything `pluginos setup` touches outside its own logic, injectable for tests. */
export interface SetupEnv {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  /** Ask a yes/no question; Enter means yes. */
  ask(question: string): Promise<boolean>;
  /** Run a helper program (Finder reveal, clipboard). Rejects on failure. */
  run(cmd: string, args: string[], input?: string): Promise<void>;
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

export function detectAgents(e: Pick<SetupEnv, "platform" | "home" | "env">): DetectedAgent[] {
  const found: DetectedAgent[] = [];
  const p = pathFor(e.platform);
  if (existsSync(p.join(e.home, ".cursor"))) {
    found.push({ id: "cursor", name: "Cursor", configPath: cursorConfigPath(e.platform, e.home) });
  }
  const desktop = claudeDesktopConfigPath(e.platform, e.home, e.env);
  if (desktop && existsSync(desktop)) {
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
  let reveal: [string, string[]] | null = null;
  let copy: string | null = null;
  if (platform === "darwin") {
    reveal = ["open", ["-R", manifestPath]];
    copy = "pbcopy";
  } else if (platform === "win32") {
    reveal = ["explorer", [`/select,${manifestPath}`]];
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
  const revealed = reveal ? await attempt(() => run(reveal[0], reveal[1], undefined)) : false;
  const copied = copy ? await attempt(() => run(copy, [], manifestPath)) : false;
  return { revealed, copied };
}

function defaultRun(cmd: string, args: string[], input?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: [input === undefined ? "ignore" : "pipe", "ignore", "ignore"],
      windowsHide: true,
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
      if (code === 0 || cmd === "explorer") resolve();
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
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: defaultAsk,
    run: defaultRun,
    log: (line) => console.log(line),
    installBridge: () => installBridge(),
  };
}

/** Add or update the pluginos entry in one agent's config. False when it failed. */
async function configureAgent(agent: DetectedAgent, e: SetupEnv, yes: boolean): Promise<boolean> {
  const version = getPackageVersion();
  const configPath = agent.configPath as string;
  const state = await inspectPluginosEntry(configPath);
  if (state.kind === "invalid") {
    e.log(`  ✗ ${agent.name}: ${state.error}`);
    return false;
  }
  if (state.kind === "same") {
    e.log(`  ✓ ${agent.name} already has PluginOS ${version}.`);
    return true;
  }
  if (state.kind === "custom") {
    e.log(`  ✓ ${agent.name} already has a custom PluginOS entry; left as it is.`);
    return true;
  }

  const updating = state.kind === "differs";
  if (updating) e.log(`  ${agent.name} runs ${state.spec}; this is ${version}.`);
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

  const result = await writeCursorMcpConfig({ configPath }).catch(
    (err: Error) => ({ ok: false, error: err.message }) as const
  );
  if (!result.ok) {
    e.log(`  ✗ ${agent.name}: ${result.error}`);
    return false;
  }
  e.log(`  ✓ ${updating ? "Updated" : "Added"} PluginOS in ${agent.name} (${configPath}).`);
  e.log(`    Restart ${agent.name} to load it.`);
  return true;
}

function figmaSteps(
  manifestPath: string,
  platform: NodeJS.Platform,
  done: { revealed: boolean; copied: boolean }
): string[] {
  const lines = ["In Figma desktop:", "  1. Plugins → Development → Import plugin from manifest…"];
  if (platform === "darwin") {
    lines.push(
      done.copied
        ? "  2. Press ⌘⇧G, paste (already copied), Open."
        : `  2. Press ⌘⇧G, paste this path, Open: ${manifestPath}`
    );
  } else if (platform === "win32") {
    lines.push(
      done.copied
        ? "  2. Paste into the File name box (already copied), Open."
        : `  2. Paste this path into the File name box, Open: ${manifestPath}`
    );
  } else {
    lines.push(`  2. Choose this file, Open: ${manifestPath}`);
  }
  lines.push("  3. Then run PluginOS Bridge.");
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
      if (!(await configureAgent(agent, e, yes))) ok = false;
    }
  }
  e.log("");

  const manifestPath = bridgeManifestPath(e.home, e.platform);
  const done = await revealAndCopy(manifestPath, e.platform, e.run);
  e.log(`Plugin manifest: ${manifestPath}`);
  if (done.revealed) {
    e.log(e.platform === "win32" ? "(Selected in Explorer.)" : "(Shown in Finder.)");
  }
  e.log("");
  for (const line of figmaSteps(manifestPath, e.platform, done)) e.log(line);
  e.log("");
  e.log("Check it: npx pluginos doctor");
  return ok ? 0 : 1;
}
