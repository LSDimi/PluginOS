import { readFile, access } from "node:fs/promises";
import { join } from "node:path";
import {
  installBridge,
  BRIDGE_VERSION_FILE,
  type InstallOptions,
  type InstallResult,
} from "./cli/install.js";
import { bridgeTargetDir } from "./bridge-paths.js";
import { olderThan } from "./semver.js";
import { getPackageVersion } from "./version.js";

export { BRIDGE_VERSION_FILE };

export interface RefreshOptions {
  /** Defaults to `~/.pluginos/bridge`. */
  targetDir?: string;
  /** Defaults to the bridge files bundled with this package. */
  sourceDir?: string;
  /** Defaults to the running package version. */
  runningVersion?: string;
  /** One line per refresh or failure; defaults to stderr (stdout is the MCP stream). */
  log?: (line: string) => void;
  install?: (opts: InstallOptions) => Promise<InstallResult>;
}

export type RefreshOutcome =
  | { action: "absent" }
  | { action: "current" | "newer"; installed: string }
  | { action: "refreshed"; from: string | null; to: string }
  | { action: "failed"; error: string };

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The release that installed the bridge files: the version file written by
 * `installBridge`, else (installs that predate it) the pinned `pluginos@x`
 * the panel shows in ui.html. Null when neither says.
 */
export async function installedBridgeVersion(targetDir: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(join(targetDir, BRIDGE_VERSION_FILE), "utf-8")) as {
      version?: unknown;
    };
    if (typeof parsed.version === "string" && parsed.version.length > 0) return parsed.version;
  } catch {
    // fall through to ui.html
  }
  try {
    const ui = await readFile(join(targetDir, "ui.html"), "utf-8");
    const m = /pluginos@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]*[0-9A-Za-z])?)/.exec(ui);
    if (m) return m[1];
  } catch {
    // unreadable
  }
  return null;
}

/**
 * Keep an imported development plugin current: Figma reads its files from
 * disk on every run, so refreshing them here means the next plugin launch
 * runs this release. Only touches a folder that already holds a manifest,
 * never downgrades, and never throws.
 */
export async function refreshBridgeIfOlder(opts: RefreshOptions = {}): Promise<RefreshOutcome> {
  const targetDir = opts.targetDir ?? bridgeTargetDir();
  const running = opts.runningVersion ?? getPackageVersion();
  const log = opts.log ?? ((line: string) => console.error(line));
  const install = opts.install ?? installBridge;
  try {
    if (!(await exists(join(targetDir, "manifest.json")))) return { action: "absent" };
    const installed = await installedBridgeVersion(targetDir);
    if (installed !== null && !olderThan(installed, running)) {
      return { action: olderThan(running, installed) ? "newer" : "current", installed };
    }
    const result = await install({ sourceDir: opts.sourceDir, targetDir, version: running });
    if (!result.ok) {
      const error = result.error ?? "unknown error";
      log(`[daemon] Could not update the Figma bridge files in ${targetDir}: ${error}`);
      return { action: "failed", error };
    }
    log(
      `[daemon] Updated the Figma bridge files from ${installed ?? "an older release"} to ${running}; reopen PluginOS Bridge in Figma to use them.`
    );
    return { action: "refreshed", from: installed, to: running };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    try {
      log(`[daemon] Could not update the Figma bridge files in ${targetDir}: ${error}`);
    } catch {
      // logging must not throw either
    }
    return { action: "failed", error };
  }
}
