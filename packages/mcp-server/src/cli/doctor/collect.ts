import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { controlPortFromEnv } from "../../control/paths.js";
import { readPs } from "../../diagnose/processes.js";
import { diagnose, type Diagnosis } from "../../diagnose/scan.js";

export type FixAction =
  /** One app's pre-1.0 server: every process of it (wrapper, npm exec, node). */
  | { kind: "stop-process"; pids: number[]; app: string }
  | { kind: "remove-file"; path: string }
  | { kind: "rewrite-pin"; file: string; jsonPath: string[]; from: string; to: string }
  | { kind: "remove-dir"; path: string }
  | { kind: "manual"; steps: string[] };

export interface Finding {
  id: string;
  severity: "error" | "warn" | "info";
  message: string;
  fix?: FixAction;
}

export interface DesktopProfile {
  dir: string;
  name: string;
  extensionVersion: string | null;
  /** false when Claude Desktop has the extension turned off; null when there is no extension. */
  extensionEnabled: boolean | null;
  configEntries: Array<{ key: string; spec: string }>;
}

export interface DoctorReport {
  diagnosis: Diagnosis;
  desktopProfiles: DesktopProfile[];
  /** From ~/.claude.json (top level and per project), the cwd's .mcp.json and the plugin cache. */
  claudeCode: Array<{ file: string; spec: string }>;
  npxCopies: Array<{ dir: string; version: string }>;
  /** PluginOS copies Claude Desktop synced into Cowork sessions from an account. */
  coworkPlugins: Array<{ app: string; dir: string; version: string | null; spec: string | null }>;
  legacyFiles: string[];
  findings: Finding[];
}

export interface CollectOptions {
  home: string;
  appSupportDir: string;
  psOutput?: string;
  currentVersion: string;
  /** Defaults: 9500-9510 and PLUGINOS_CONTROL_PORT / 9499. Tests pass their own. */
  portRange?: [number, number];
  controlPort?: number;
  /** Directory whose .mcp.json is read (default: process.cwd()). */
  cwd?: string;
}

/** Legacy (pre-1.0) files doctor may report and remove; nothing under v1/. */
export const LEGACY_FILE_NAMES = ["server.pid", "server.pid.lock", "state.json"];

const DOCTOR = "npx pluginos doctor";

// ---------------------------------------------------------------- helpers

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}

async function listDirs(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

interface PinEntry {
  key: string;
  spec: string;
  /** Path from the JSON root to the spec string. */
  jsonPath: string[];
}

/**
 * PluginOS entries of an `mcpServers` object: only the server key and the
 * argument naming pluginos. Nothing else (other servers, env) is copied out.
 */
function pluginosEntries(servers: unknown, prefix: string[]): PinEntry[] {
  if (!isObject(servers)) return [];
  const out: PinEntry[] = [];
  for (const [key, server] of Object.entries(servers)) {
    if (!isObject(server) || !Array.isArray(server.args)) continue;
    const i = server.args.findIndex((a) => typeof a === "string" && /pluginos/i.test(a));
    if (i < 0) continue;
    out.push({
      key,
      spec: server.args[i] as string,
      jsonPath: [...prefix, "mcpServers", key, "args", String(i)],
    });
  }
  return out;
}

/** True for `pluginos@next`: the beta channel, which follows the newest beta. */
export function isNextChannelSpec(spec: string): boolean {
  return /^pluginos@next$/i.test(spec);
}

/**
 * True for an npm spec of pluginos with no version: bare `pluginos` or a
 * non-version tag such as `pluginos@latest`. The `next` channel is not
 * unpinned (it is reported separately). Local paths are not npm specs.
 */
export function isUnpinnedNpmSpec(spec: string): boolean {
  return (
    /^pluginos(?:@[^/\\\s]*)?$/i.test(spec) &&
    !isNextChannelSpec(spec) &&
    pinnedVersion(spec) === null
  );
}

/** The version a spec pins (`pluginos@1.0.0-beta.1` → `1.0.0-beta.1`), or null when unpinned. */
export function pinnedVersion(spec: string): string | null {
  const m = /pluginos@[~^=v]*(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)/i.exec(spec);
  return m ? m[1] : null;
}

function parts(v: string): number[] {
  return v
    .split("-")[0]
    .split(".")
    .map((x) => Number(x) || 0);
}

export function majorOf(v: string): number {
  return parts(v)[0] ?? 0;
}

function prereleaseOf(v: string): string[] | null {
  const i = v.indexOf("-");
  return i < 0
    ? null
    : v
        .slice(i + 1)
        .split("+")[0]
        .split(".");
}

/** Semver precedence: a prerelease sorts below its release; prerelease ids compare per semver. */
export function olderThan(a: string, b: string): boolean {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  const ra = prereleaseOf(a);
  const rb = prereleaseOf(b);
  if (!ra && !rb) return false;
  if (!ra) return false;
  if (!rb) return true;
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
    const x = ra[i];
    const y = rb[i];
    if (x === undefined) return true;
    if (y === undefined) return false;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y);
    if (nx !== ny) return nx;
    return x < y;
  }
  return false;
}

/** "error" below the current major, "warn" older within it, null when current. */
function staleness(version: string, current: string): "error" | "warn" | null {
  if (majorOf(version) < majorOf(current)) return "error";
  if (olderThan(version, current)) return "warn";
  return null;
}

function unpinnedMessage(file: string, e: { key: string; spec: string }, current: string): string {
  return `${file} runs "${e.key}" as ${e.spec} with no version; it starts whatever npm's latest PluginOS is (older than this ${current}), which runs its own pre-1.0 server.`;
}

function nextChannelMessage(file: string, e: { key: string; spec: string }): string {
  return `${file} runs "${e.key}" as ${e.spec}, the beta channel; it starts the newest beta each time.`;
}

// --------------------------------------------------------------- scanners

/**
 * Whether Claude Desktop has the extension on. Only the `isEnabled` field of
 * `Claude Extensions Settings/<id>.json` is read (the file can hold user
 * config values such as API keys); a missing file or field means enabled.
 */
async function extensionEnabledFlag(profileDir: string, id: string): Promise<boolean> {
  const settings = await readJson(join(profileDir, "Claude Extensions Settings", `${id}.json`));
  return !(isObject(settings) && settings.isEnabled === false);
}

async function extensionInfo(
  profileDir: string
): Promise<{ version: string; enabled: boolean } | null> {
  const extDir = join(profileDir, "Claude Extensions");
  for (const name of await listDirs(extDir)) {
    if (!/pluginos/i.test(name)) continue;
    const manifest = await readJson(join(extDir, name, "manifest.json"));
    if (isObject(manifest) && typeof manifest.version === "string") {
      return { version: manifest.version, enabled: await extensionEnabledFlag(profileDir, name) };
    }
  }
  return null;
}

async function scanDesktop(
  appSupportDir: string
): Promise<Array<DesktopProfile & { pins: PinEntry[] }>> {
  const profiles: Array<DesktopProfile & { pins: PinEntry[] }> = [];
  for (const name of await listDirs(appSupportDir)) {
    const dir = join(appSupportDir, name);
    const configFile = join(dir, "claude_desktop_config.json");
    const hasExt = await isDir(join(dir, "Claude Extensions"));
    const hasConfig = (await fileSize(configFile)) !== null;
    if (!hasExt && !hasConfig) continue;
    const config = hasConfig ? await readJson(configFile) : undefined;
    const pins = isObject(config) ? pluginosEntries(config.mcpServers, []) : [];
    const ext = hasExt ? await extensionInfo(dir) : null;
    profiles.push({
      dir,
      name,
      extensionVersion: ext?.version ?? null,
      extensionEnabled: ext ? ext.enabled : null,
      configEntries: pins.map(({ key, spec }) => ({ key, spec })),
      pins,
    });
  }
  return profiles;
}

interface CodeEntry extends PinEntry {
  file: string;
  /** Plugin-cache copies are managed by Claude Code: never rewrite them. */
  managed: boolean;
}

/**
 * The pluginos plugin directories Claude Code actually runs. Claude Code keeps
 * old versions in its cache after an update, so the installed version comes
 * from installed_plugins.json; without that file, every cached copy counts.
 */
async function pluginInstallDirs(home: string): Promise<string[]> {
  const plugins = join(home, ".claude", "plugins");
  const installed = await readJson(join(plugins, "installed_plugins.json"));
  if (isObject(installed) && isObject(installed.plugins)) {
    const dirs: string[] = [];
    for (const [id, entries] of Object.entries(installed.plugins)) {
      if (!/^pluginos@/i.test(id) || !Array.isArray(entries)) continue;
      for (const e of entries) {
        if (isObject(e) && typeof e.installPath === "string") dirs.push(e.installPath);
      }
    }
    return dirs;
  }
  const cache = join(plugins, "cache");
  const dirs: string[] = [];
  for (const market of await listDirs(cache)) {
    const pluginDir = join(cache, market, "pluginos");
    for (const ver of await listDirs(pluginDir)) dirs.push(join(pluginDir, ver));
  }
  return dirs;
}

async function scanClaudeCode(home: string, cwd: string): Promise<CodeEntry[]> {
  const out: CodeEntry[] = [];
  const userFile = join(home, ".claude.json");
  const user = await readJson(userFile);
  if (isObject(user)) {
    for (const p of pluginosEntries(user.mcpServers, []))
      out.push({ ...p, file: userFile, managed: false });
    if (isObject(user.projects)) {
      for (const [proj, cfg] of Object.entries(user.projects)) {
        if (!isObject(cfg)) continue;
        for (const p of pluginosEntries(cfg.mcpServers, ["projects", proj]))
          out.push({ ...p, file: userFile, managed: false });
      }
    }
  }
  const projectFile = join(cwd, ".mcp.json");
  const project = await readJson(projectFile);
  if (isObject(project)) {
    for (const p of pluginosEntries(project.mcpServers, []))
      out.push({ ...p, file: projectFile, managed: false });
  }
  for (const dir of await pluginInstallDirs(home)) {
    const file = join(dir, ".mcp.json");
    const cfg = await readJson(file);
    if (!isObject(cfg)) continue;
    for (const p of pluginosEntries(cfg.mcpServers, [])) out.push({ ...p, file, managed: true });
  }
  return out;
}

/** npm's npx cache roots (`~/.npm/_npx`, plus `%LOCALAPPDATA%/npm-cache/_npx` on Windows). */
export function npxRoots(home: string): string[] {
  const roots = [join(home, ".npm", "_npx")];
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    roots.push(join(process.env.LOCALAPPDATA, "npm-cache", "_npx"));
  }
  return roots;
}

async function scanNpx(home: string): Promise<Array<{ dir: string; version: string }>> {
  const out: Array<{ dir: string; version: string }> = [];
  for (const root of npxRoots(home)) {
    for (const hash of await listDirs(root)) {
      const pkg = await readJson(join(root, hash, "node_modules", "pluginos", "package.json"));
      if (isObject(pkg) && typeof pkg.version === "string") {
        out.push({ dir: join(root, hash), version: pkg.version });
      }
    }
  }
  return out;
}

/**
 * PluginOS plugin copies under `<App>/local-agent-mode-sessions/<id>/<id>/rpm/plugin_*`.
 * Only the plugin name and version and the pluginos arg are read.
 */
async function scanCowork(
  appSupportDir: string
): Promise<Array<{ app: string; dir: string; version: string | null; spec: string | null }>> {
  const out: Array<{ app: string; dir: string; version: string | null; spec: string | null }> = [];
  for (const app of await listDirs(appSupportDir)) {
    const sessions = join(appSupportDir, app, "local-agent-mode-sessions");
    for (const a of await listDirs(sessions)) {
      for (const b of await listDirs(join(sessions, a))) {
        const rpm = join(sessions, a, b, "rpm");
        for (const name of await listDirs(rpm)) {
          if (!name.startsWith("plugin_")) continue;
          const dir = join(rpm, name);
          const manifest = await readJson(join(dir, ".claude-plugin", "plugin.json"));
          if (!isObject(manifest) || manifest.name !== "pluginos") continue;
          const mcp = await readJson(join(dir, ".mcp.json"));
          const pins = isObject(mcp) ? pluginosEntries(mcp.mcpServers, []) : [];
          const pin = pins.find((p) => p.key === "pluginos") ?? pins[0];
          out.push({
            app,
            dir,
            version: typeof manifest.version === "string" ? manifest.version : null,
            spec: pin?.spec ?? null,
          });
        }
      }
    }
  }
  // The same copy is synced into every session: one entry per (app, version, spec).
  const seen = new Set<string>();
  return out.filter((c) => {
    const key = JSON.stringify([c.app, c.version, c.spec]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------- collect

/** Everything doctor knows about PluginOS on this machine. Reads only. */
export async function collectReport(opts: CollectOptions): Promise<DoctorReport> {
  const current = opts.currentVersion;
  const legacyDir = join(opts.home, ".pluginos");
  const [diagnosis, desktop, code, npxCopies, coworkPlugins, psTable] = await Promise.all([
    diagnose({
      portRange: opts.portRange ?? [9500, 9510],
      controlPort: opts.controlPort ?? controlPortFromEnv(),
      psOutput: opts.psOutput,
      currentVersion: current,
    }),
    scanDesktop(opts.appSupportDir),
    scanClaudeCode(opts.home, opts.cwd ?? process.cwd()),
    scanNpx(opts.home),
    scanCowork(opts.appSupportDir),
    opts.psOutput ?? readPs(),
  ]);

  const findings: Finding[] = [];

  // Desktop profiles
  for (const p of desktop) {
    if (p.extensionVersion && p.extensionEnabled === false) {
      findings.push({
        id: `desktop-extension-off:${p.name}`,
        severity: "info",
        message: `${p.name} has the PluginOS ${p.extensionVersion} extension installed but turned off; you can remove it in Settings > Extensions.`,
        fix: {
          kind: "manual",
          steps: [`In ${p.name}, open Settings > Extensions to remove the PluginOS extension.`],
        },
      });
    }
    const extOn = p.extensionVersion !== null && p.extensionEnabled !== false;
    if (extOn && p.pins.length > 0) {
      findings.push({
        id: `desktop-duplicate:${p.name}`,
        severity: "warn",
        message: `${p.name} has two PluginOS entries: the installed extension (${p.extensionVersion}) and "${p.pins[0].key}" (${p.pins[0].spec}) in claude_desktop_config.json. Each starts its own server; keep one.`,
        fix: {
          kind: "manual",
          steps: [
            `In ${p.name}, open Settings > Extensions and remove the PluginOS extension, or remove "${p.pins[0].key}" from ${join(p.dir, "claude_desktop_config.json")}.`,
            `Restart ${p.name}.`,
          ],
        },
      });
    }
    if (extOn && p.extensionVersion) {
      const sev = staleness(p.extensionVersion, current);
      if (sev) {
        findings.push({
          id: `desktop-extension:${p.name}`,
          severity: sev,
          message: `${p.name} has the PluginOS ${p.extensionVersion} extension installed; this is PluginOS ${current}.`,
          fix: {
            kind: "manual",
            steps: [
              `In ${p.name}, open Settings > Extensions and update or remove the PluginOS extension.`,
              `Restart ${p.name}, then run: ${DOCTOR}`,
            ],
          },
        });
      }
    }
    for (const pin of p.pins) {
      if (isNextChannelSpec(pin.spec)) {
        findings.push({
          id: `desktop-next:${p.name}:${pin.key}`,
          severity: "info",
          message: nextChannelMessage(join(p.dir, "claude_desktop_config.json"), pin),
        });
        continue;
      }
      if (isUnpinnedNpmSpec(pin.spec)) {
        findings.push({
          id: `desktop-unpinned:${p.name}:${pin.key}`,
          severity: "warn",
          message: unpinnedMessage(join(p.dir, "claude_desktop_config.json"), pin, current),
          fix: {
            kind: "rewrite-pin",
            file: join(p.dir, "claude_desktop_config.json"),
            jsonPath: pin.jsonPath,
            from: pin.spec,
            to: `pluginos@${current}`,
          },
        });
        continue;
      }
      const v = pinnedVersion(pin.spec);
      const sev = v ? staleness(v, current) : null;
      if (!sev) continue;
      findings.push({
        id: `desktop-pin:${p.name}:${pin.key}`,
        severity: sev,
        message: `${p.name}'s claude_desktop_config.json pins "${pin.key}" to ${pin.spec}; this is PluginOS ${current}.`,
        fix: {
          kind: "rewrite-pin",
          file: join(p.dir, "claude_desktop_config.json"),
          jsonPath: pin.jsonPath,
          from: pin.spec,
          to: `pluginos@${current}`,
        },
      });
    }
  }

  // Claude Code
  for (const c of code) {
    if (isNextChannelSpec(c.spec)) {
      findings.push({
        id: `claude-code-next:${c.file}:${c.jsonPath.join("/")}`,
        severity: "info",
        message: nextChannelMessage(c.file, c),
      });
      continue;
    }
    if (isUnpinnedNpmSpec(c.spec)) {
      findings.push({
        id: `claude-code-unpinned:${c.file}:${c.jsonPath.join("/")}`,
        severity: "warn",
        message: unpinnedMessage(c.file, c, current),
        fix: c.managed
          ? {
              kind: "manual",
              steps: ["In Claude Code, run /plugin and update the pluginos plugin."],
            }
          : {
              kind: "rewrite-pin",
              file: c.file,
              jsonPath: c.jsonPath,
              from: c.spec,
              to: `pluginos@${current}`,
            },
      });
      continue;
    }
    const v = pinnedVersion(c.spec);
    const sev = v ? staleness(v, current) : null;
    if (!sev) continue;
    findings.push({
      id: `claude-code-pin:${c.file}:${c.jsonPath.join("/")}`,
      severity: sev,
      message: `${c.file} pins "${c.key}" to ${c.spec}; this is PluginOS ${current}.`,
      fix: c.managed
        ? {
            kind: "manual",
            steps: ["In Claude Code, run /plugin and update the pluginos plugin."],
          }
        : {
            kind: "rewrite-pin",
            file: c.file,
            jsonPath: c.jsonPath,
            from: c.spec,
            to: `pluginos@${current}`,
          },
    });
  }

  // Cowork plugin copies (re-synced from the account: no automatic fix)
  for (const c of coworkPlugins) {
    const unpinned = c.spec !== null && isUnpinnedNpmSpec(c.spec);
    const sev = c.version ? staleness(c.version, current) : null;
    if (!unpinned && !sev) continue;
    findings.push({
      id: `cowork-plugin:${[c.app, c.version ?? "unknown", c.spec ?? "none"].map((x) => x.replace(/[^A-Za-z0-9._@-]/g, "_")).join(":")}`,
      severity: sev ?? "warn",
      message: unpinned
        ? `${c.app} has an uploaded PluginOS plugin (${c.version ?? "unknown version"}) that runs ${c.spec} with no version; it starts whatever npm's latest PluginOS is, and ${c.app} re-syncs it from your account.`
        : `${c.app} has an uploaded PluginOS plugin ${c.version}; this is PluginOS ${current}. ${c.app} re-syncs it from your account.`,
      fix: {
        kind: "manual",
        steps: [
          `In ${c.app}, open Customize > Plugins and remove the uploaded PluginOS plugin.`,
          `Install PluginOS from the plugin directory instead, then run: ${DOCTOR}`,
        ],
      },
    });
  }

  // Running servers
  const stale = diagnosis.processes.filter(
    (p) => p.version !== null && majorOf(p.version) < 1 && olderThan(p.version, current)
  );
  // One finding per app server: group each process under its topmost stale ancestor.
  const byPid = new Map(stale.map((p) => [p.pid, p]));
  const groups = new Map<number, typeof stale>();
  for (const p of stale) {
    let root = p;
    for (let i = 0; i < 10 && byPid.has(root.ppid); i++) root = byPid.get(root.ppid)!;
    const group = groups.get(root.pid) ?? [];
    group.push(p);
    groups.set(root.pid, group);
  }
  for (const [rootPid, group] of groups) {
    const root = byPid.get(rootPid)!;
    const by = root.parentApp === "unknown" ? "" : ` started by ${root.parentApp}`;
    const pids = group.map((p) => p.pid);
    const label = pids.length === 1 ? `pid ${pids[0]}` : `pids ${pids.join(", ")}`;
    findings.push({
      id: `process:${rootPid}`,
      severity: "warn",
      message: `PluginOS ${root.version} (${label})${by} is still running.`,
      fix: { kind: "stop-process", pids, app: root.parentApp },
    });
  }

  // npx copies (never one a running process uses)
  for (const c of npxCopies) {
    if (!olderThan(c.version, current)) continue;
    const inUse = psTable.split("\n").some((line) => line.includes(c.dir));
    findings.push({
      id: `npx:${c.dir}`,
      severity: "info",
      message: `An old npx copy of PluginOS ${c.version} is cached in ${c.dir}.${inUse ? " A running process uses it; it can be removed once that process is gone." : ""}`,
      fix: inUse ? undefined : { kind: "remove-dir", path: c.dir },
    });
  }

  // Legacy state files
  const legacyFiles: string[] = [];
  const oldRunning = diagnosis.processes.some((p) => p.version === null || majorOf(p.version) < 1);
  for (const name of LEGACY_FILE_NAMES) {
    const path = join(legacyDir, name);
    const size = await fileSize(path);
    if (size === null) continue;
    legacyFiles.push(path);
    const what =
      name === "server.pid.lock" && size === 0
        ? `The pre-1.0 lock file ${path} is empty, which switched off the old one-server check.`
        : `The pre-1.0 file ${path} is left over; PluginOS 1.x does not use it.`;
    findings.push({
      id: `legacy:${basename(path)}`,
      severity: "warn",
      message: oldRunning
        ? `${what} Remove it after the older PluginOS servers are gone (run ${DOCTOR} again).`
        : what,
      fix: oldRunning ? undefined : { kind: "remove-file", path },
    });
  }

  return {
    diagnosis,
    desktopProfiles: desktop.map(
      ({ dir, name, extensionVersion, extensionEnabled, configEntries }) => ({
        dir,
        name,
        extensionVersion,
        extensionEnabled,
        configEntries,
      })
    ),
    claudeCode: code.map(({ file, spec }) => ({ file, spec })),
    npxCopies,
    coworkPlugins,
    legacyFiles,
    findings,
  };
}
