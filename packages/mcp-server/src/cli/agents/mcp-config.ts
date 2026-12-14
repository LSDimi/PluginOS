// Reading and editing the `mcpServers.pluginos` entry of a GUI agent's MCP
// config (Cursor's mcp.json, Claude Desktop's claude_desktop_config.json).
import { readFile, writeFile, rename, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, posix } from "node:path";
import { olderThan } from "../../semver.js";

export type McpConfigRead =
  | { kind: "missing" }
  | { kind: "ok"; data: Record<string, unknown>; servers: Record<string, unknown> }
  | { kind: "invalid"; message: string; comments: boolean };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function describe(v: unknown): string {
  return Array.isArray(v) ? "an array" : v === null ? "null" : typeof v;
}

/** `//` or `/* … *\/` outside a string literal: JSON with comments (JSONC). */
function hasComments(raw: string): boolean {
  return /^\s*\/\/|\/\*[\s\S]*?\*\/|[,{[]\s*\/\//m.test(raw);
}

export async function readMcpConfig(path: string): Promise<McpConfigRead> {
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch {
    return { kind: "missing" };
  }
  if (raw.trim() === "") return { kind: "ok", data: {}, servers: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    if (hasComments(raw)) {
      return {
        kind: "invalid",
        comments: true,
        message: "comments aren't supported in this file; add the entry by hand:",
      };
    }
    return {
      kind: "invalid",
      comments: false,
      message: `${path} contains invalid JSON — fix it first, then re-run`,
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      kind: "invalid",
      comments: false,
      message: `${path} must be a JSON object at the top level — it is ${describe(parsed)}`,
    };
  }
  const servers = parsed.mcpServers;
  if (servers !== undefined && !isPlainObject(servers)) {
    return {
      kind: "invalid",
      comments: false,
      message: `"mcpServers" in ${path} must be an object — it is ${describe(servers)}; fix it, then re-run`,
    };
  }
  return { kind: "ok", data: parsed, servers: servers ?? {} };
}

/**
 * What the existing entry says, and whether setup may touch it:
 * - absent:       no entry; add one
 * - same:         pinned to this version
 * - older:        pinned to an older version at `args[argIndex]`; offer to update that one arg
 * - newer:        pinned higher; never moved down
 * - channel:      `pluginos`, `@latest`, `@next` or another tag; left as chosen
 * - unrecognised: mentions `pluginos@x` in a shape setup can't edit safely (e.g. one
 *                 `cmd /c "npx …"` string); say what to change
 * - custom:       another command (a local checkout); left alone
 */
export type EntryState =
  | { kind: "absent" | "custom" }
  | { kind: "same"; spec: string }
  | { kind: "older"; spec: string; argIndex: number }
  | { kind: "newer" | "channel" | "unrecognised"; spec: string };

const SPEC_ARG = /^pluginos(@.*)?$/i;
const PINNED = /^pluginos@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/i;

export function classifyEntry(entry: unknown, current: string): EntryState {
  if (entry === undefined) return { kind: "absent" };
  if (!isPlainObject(entry)) return { kind: "custom" };
  const args = Array.isArray(entry.args) ? entry.args : [];
  const argIndex = args.findIndex((a) => typeof a === "string" && SPEC_ARG.test(a));
  if (argIndex < 0) {
    const strings = [entry.command, ...args].filter((a): a is string => typeof a === "string");
    for (const s of strings) {
      const m = /pluginos@[^\s"']+/i.exec(s);
      if (m) return { kind: "unrecognised", spec: m[0] };
    }
    return { kind: "custom" };
  }
  const spec = args[argIndex] as string;
  const pinned = PINNED.exec(spec)?.[1];
  if (!pinned) return { kind: "channel", spec };
  if (olderThan(pinned, current)) return { kind: "older", spec, argIndex };
  if (olderThan(current, pinned)) return { kind: "newer", spec };
  return { kind: "same", spec };
}

/** The existing entry with only `args[argIndex]` changed: env, disabled and the rest stay. */
export function withSpec(
  entry: Record<string, unknown>,
  argIndex: number,
  version: string
): Record<string, unknown> {
  const args = [...(entry.args as unknown[])];
  args[argIndex] = `pluginos@${version}`;
  return { ...entry, args };
}

const STANDARD_BIN_DIRS = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin"];
const DEFAULT_PATH = [
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

/**
 * A new entry pinned to `version`. GUI apps on macOS and Linux start without
 * the shell's PATH, so a node from nvm, volta, fnm or asdf (anything outside
 * the standard bin dirs) gets the absolute npx next to it plus an env.PATH
 * with that bin dir first. Windows GUI apps get the user PATH from the
 * registry, where those managers put their shims, so plain `npx` works there.
 */
export function newEntry(
  version: string,
  execPath: string,
  platform: NodeJS.Platform
): Record<string, unknown> {
  const args = ["-y", `pluginos@${version}`];
  if (platform === "win32") return { command: "npx", args };
  const binDir = posix.dirname(execPath);
  if (STANDARD_BIN_DIRS.includes(binDir)) return { command: "npx", args };
  const npx = posix.join(binDir, "npx");
  return {
    command: existsSync(npx) ? npx : "npx",
    args,
    env: { PATH: [binDir, ...DEFAULT_PATH.filter((d) => d !== binDir)].join(":") },
  };
}

/** The JSON to paste by hand when setup can't edit the file. */
export function entrySnippet(entry: Record<string, unknown>): string {
  return JSON.stringify({ mcpServers: { pluginos: entry } }, null, 2);
}

export async function writeMcpConfig(path: string, data: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
