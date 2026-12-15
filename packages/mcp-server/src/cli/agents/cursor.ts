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

  const existing = parsed.mcpServers;
  if (
    existing !== undefined &&
    (typeof existing !== "object" || existing === null || Array.isArray(existing))
  ) {
    return {
      ok: false,
      configPath,
      error: `"mcpServers" in ${configPath} must be an object — fix it first, then re-run`,
    };
  }
  const mcpServers = (existing as Record<string, unknown> | undefined) ?? {};
  // Keep the user's own keys on an existing entry (env, disabled, …).
  const prev = mcpServers.pluginos;
  mcpServers.pluginos =
    typeof prev === "object" && prev !== null && !Array.isArray(prev)
      ? { ...(prev as Record<string, unknown>), ...pluginosEntry() }
      : pluginosEntry();
  parsed.mcpServers = mcpServers;

  await writeAtomically(configPath, JSON.stringify(parsed, null, 2) + "\n");

  return { ok: true, configPath };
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
