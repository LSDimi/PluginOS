/* eslint-disable no-console -- CLI module emits user-facing stdout messages */
import { readFile, writeFile, rename, mkdir, access, chmod, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { runCursorAgent } from "./agents/cursor.js";
import { runGenericAgent } from "./agents/generic.js";
import { getPackageVersion } from "../version.js";
import { MAC_FINDER_TIP, ALREADY_IMPORTED_NOTE_CLI } from "@pluginos/shared";
import { bridgeTargetDir, bridgeManifestPath } from "../bridge-paths.js";

export { bridgeTargetDir, bridgeManifestPath };

const SUPPORTED_AGENTS = new Set(["cursor", "generic"]);

/** Global-install hint, pinned to the running package version (never @latest). */
export function npmInstallHint(): string {
  return `npm install -g pluginos@${getPackageVersion()}`;
}

export interface RunInstallOptions {
  skipBridge?: boolean;
  /** Test seams: default to the real platform and home directory. */
  platform?: NodeJS.Platform;
  home?: string;
}

export interface InstallOptions {
  sourceDir?: string;
  targetDir?: string;
  /** Recorded in the bridge folder's version file; defaults to the running package version. */
  version?: string;
}

/**
 * Written next to the bridge files so a later daemon can tell which release
 * installed them (Figma manifests carry no version).
 */
export const BRIDGE_VERSION_FILE = "pluginos-version.json";

export interface InstallResult {
  ok: boolean;
  action?: "installed" | "updated";
  version?: string;
  error?: string;
}

const BRIDGE_FILES = ["manifest.json", "code.js", "ui.html", "bootloader.html"] as const;

function defaultSourceDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // tsup chunks the install module; at runtime `here` can be:
  //   - dist/cli       (when imported directly by cli/index.js)
  //   - dist/          (when tsup hoists install-XXX.js to dist root)
  //   - src/cli        (when running via tsx during development)
  // Try the candidates in order; first existing wins.
  const candidates = [
    join(here, "bridge"), // dist/        → dist/bridge
    join(here, "..", "bridge"), // dist/cli     → dist/bridge
    join(here, "..", "..", "dist", "bridge"), // src/cli      → dist/bridge
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]; // fall back so the error message points to a real path
}

function defaultTargetDir(): string {
  return bridgeTargetDir();
}

/** What `pluginos install` prints after a successful bridge install. */
export function installSuccessLines(
  r: { action?: "installed" | "updated"; version?: string },
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): string[] {
  const verb = r.action === "updated" ? "✓ updated to" : "✓ PluginOS Bridge";
  const lines = [
    `${verb} v${r.version} installed to:`,
    `  ${bridgeTargetDir(home, platform)}`,
    "",
    "Next: open Figma → Plugins → Development → Import plugin from manifest…",
    `      and select: ${bridgeManifestPath(home, platform)}`,
  ];
  if (platform === "darwin") lines.push(`      ${MAC_FINDER_TIP}`);
  lines.push(`      ${ALREADY_IMPORTED_NOTE_CLI}`);
  lines.push("", 'Then run "PluginOS Bridge" from the Plugins menu and you\'re connected.');
  return lines;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readBridgeVersion(_manifestPath: string): Promise<string | null> {
  // Figma plugin manifest has no `version` field — the bridge ships in lockstep
  // with the mcp-server package, so use the mcp-server package.json as the
  // source of truth (same value as `pluginos --version`).
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "..", "package.json"), // dist/        → package.json
    join(here, "..", "..", "package.json"), // dist/cli     → package.json
    join(here, "..", "..", "..", "package.json"), // src/cli      → package.json
  ];
  for (const candidate of candidates) {
    try {
      const text = await readFile(candidate, "utf-8");
      const parsed = JSON.parse(text) as { name?: string; version?: string };
      if (
        typeof parsed.name === "string" &&
        (parsed.name === "pluginos" || parsed.name.includes("pluginos")) &&
        typeof parsed.version === "string"
      ) {
        return parsed.version;
      }
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Write via a temp file unique to this process and call, so a concurrent
 * `setup` and daemon refresh never rename each other's half-written file.
 * The temp file is removed if anything fails.
 */
async function writeAtomically(dest: string, content: string | Buffer): Promise<void> {
  const tmp = `${dest}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, content);
    await rename(tmp, dest);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function copyAtomically(src: string, dest: string): Promise<void> {
  await writeAtomically(dest, await readFile(src));
}

export async function installBridge(opts: InstallOptions = {}): Promise<InstallResult> {
  const sourceDir = opts.sourceDir ?? defaultSourceDir();
  const targetDir = opts.targetDir ?? defaultTargetDir();

  for (const name of BRIDGE_FILES) {
    if (!(await pathExists(join(sourceDir, name)))) {
      return {
        ok: false,
        error: `missing source file: ${name} (looked in ${sourceDir})`,
      };
    }
  }

  const targetManifest = join(targetDir, "manifest.json");
  const alreadyInstalled = await pathExists(targetManifest);
  const action: "installed" | "updated" = alreadyInstalled ? "updated" : "installed";

  try {
    await mkdir(targetDir, { recursive: true });
    await chmod(targetDir, 0o700).catch(() => {
      // chmod may fail on Windows/special FS — ignore
    });

    // manifest.json goes last: until it exists a fresh folder is not an
    // install (the daemon refresh skips it, Figma cannot import it).
    for (const name of BRIDGE_FILES) {
      if (name === "manifest.json") continue;
      await copyAtomically(join(sourceDir, name), join(targetDir, name));
    }
    await writeAtomically(
      join(targetDir, BRIDGE_VERSION_FILE),
      JSON.stringify({ version: opts.version ?? getPackageVersion() }) + "\n"
    );
    await copyAtomically(join(sourceDir, "manifest.json"), join(targetDir, "manifest.json"));
  } catch (err) {
    return {
      ok: false,
      error: `filesystem error during install: ${(err as Error).message}`,
    };
  }

  const version = (await readBridgeVersion(join(targetDir, "manifest.json"))) ?? "?";
  return { ok: true, action, version };
}

export async function runInstall(args: string[], opts: RunInstallOptions = {}): Promise<number> {
  const withAgentIdx = args.indexOf("--with-agent");
  const agent = withAgentIdx >= 0 ? args[withAgentIdx + 1] : null;

  if (agent !== null && !SUPPORTED_AGENTS.has(agent)) {
    console.error(`✗ unknown agent: ${agent}`);
    console.error("supported agents: cursor, generic");
    return 1;
  }

  if (!opts.skipBridge) {
    const result = await installBridge();
    if (!result.ok) {
      console.error(`✗ ${result.error}`);
      console.error(`Try: ${npmInstallHint()}`);
      return 1;
    }

    for (const line of installSuccessLines(result, opts.platform, opts.home)) console.log(line);
  }

  if (agent === "cursor") {
    console.log("");
    const code = await runCursorAgent();
    if (code !== 0) return code;
  } else if (agent === "generic") {
    console.log("");
    const code = await runGenericAgent();
    if (code !== 0) return code;
  }

  return 0;
}
