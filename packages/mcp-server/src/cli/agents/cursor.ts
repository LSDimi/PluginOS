/* eslint-disable no-console -- CLI module emits user-facing stdout messages */
import { readFile, writeFile, rename, mkdir, access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { getPackageVersion } from "../../version.js";

export interface CursorOptions {
  configPath?: string;
}

export interface CursorResult {
  ok: boolean;
  configPath?: string;
  error?: string;
}

function pluginosEntry(): { command: string; args: string[] } {
  return {
    command: "npx",
    args: ["-y", `pluginos@${getPackageVersion()}`],
  };
}

function defaultConfigPath(): string {
  return join(homedir(), ".cursor", "mcp.json");
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomically(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, path);
}

export async function writeCursorMcpConfig(opts: CursorOptions = {}): Promise<CursorResult> {
  const configPath = opts.configPath ?? defaultConfigPath();

  await mkdir(dirname(configPath), { recursive: true });

  let parsed: Record<string, unknown> = {};
  if (await pathExists(configPath)) {
    const raw = await readFile(configPath, "utf-8");
    let raw_parsed: unknown;
    try {
      raw_parsed = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        configPath,
        error: `${configPath} contains invalid JSON — fix it first, then re-run`,
      };
    }
    if (typeof raw_parsed !== "object" || raw_parsed === null || Array.isArray(raw_parsed)) {
      return {
        ok: false,
        configPath,
        error: `${configPath} must be a JSON object at the top level — current contents are ${Array.isArray(raw_parsed) ? "an array" : raw_parsed === null ? "null" : typeof raw_parsed}`,
      };
    }
    parsed = raw_parsed as Record<string, unknown>;
  }

  const mcpServers = (parsed.mcpServers as Record<string, unknown> | undefined) ?? {};
  mcpServers.pluginos = pluginosEntry();
  parsed.mcpServers = mcpServers;

  await writeAtomically(configPath, JSON.stringify(parsed, null, 2) + "\n");

  return { ok: true, configPath };
}

/**
 * What a config file already says about PluginOS:
 * - absent:  no `mcpServers.pluginos` (or no file)
 * - same:    pinned to the running version
 * - differs: an npx `pluginos` spec pinned to another version, or unpinned
 * - custom:  some other command (a local checkout, a wrapper): left alone
 * - invalid: not a JSON object
 */
export type PluginosEntryState =
  | { kind: "absent" | "same" | "custom" }
  | { kind: "differs"; spec: string }
  | { kind: "invalid"; error: string };

export async function inspectPluginosEntry(configPath: string): Promise<PluginosEntryState> {
  if (!(await pathExists(configPath))) return { kind: "absent" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(configPath, "utf-8"));
  } catch {
    return {
      kind: "invalid",
      error: `${configPath} contains invalid JSON — fix it first, then re-run`,
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "invalid", error: `${configPath} must be a JSON object at the top level` };
  }
  const servers = (parsed as Record<string, unknown>).mcpServers;
  const entry =
    typeof servers === "object" && servers !== null
      ? (servers as Record<string, unknown>).pluginos
      : undefined;
  if (typeof entry !== "object" || entry === null) return { kind: "absent" };
  const args = (entry as { args?: unknown }).args;
  const spec = Array.isArray(args)
    ? args.find((a): a is string => typeof a === "string" && /^pluginos(@.*)?$/i.test(a))
    : undefined;
  if (spec === undefined) return { kind: "custom" };
  return spec === `pluginos@${getPackageVersion()}` ? { kind: "same" } : { kind: "differs", spec };
}

export async function runCursorAgent(): Promise<number> {
  const result = await writeCursorMcpConfig();
  if (!result.ok) {
    console.error(`✗ ${result.error}`);
    return 1;
  }
  console.log(`✓ Cursor MCP config updated:`);
  console.log(`  ${result.configPath}`);
  console.log("");
  console.log("Restart Cursor to load the new server.");
  return 0;
}
