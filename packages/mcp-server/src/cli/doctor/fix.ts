/* eslint-disable no-console -- CLI module prints manual steps */
import {
  copyFile,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { listPluginosProcesses, readPs } from "../../diagnose/processes.js";
import { LEGACY_FILE_NAMES, majorOf, npxRoots, type FixAction, type Finding } from "./collect.js";

export interface FixResult {
  id: string;
  applied: boolean;
  error?: string;
}

export interface ApplyOptions {
  /** Home dir the legacy and npx paths must sit under (default: os.homedir()). */
  home?: string;
  /** `ps` output for the apply-time process checks; tests inject it. */
  psOutput?: string;
  log?: (line: string) => void;
  /** TEST HOOK: runs after the new config is written to its temp file, before the rename. */
  beforeCommit?: (file: string) => Promise<void>;
}

/**
 * A refusal or failure whose message we wrote ourselves. Only these messages
 * reach the user: any other error (fs, JSON, signals) is reduced to its code,
 * so no file content or system wording can leak into the output.
 */
class FixError extends Error {}

const PIN_FILES = new Set(["claude_desktop_config.json", ".claude.json", ".mcp.json"]);

function question(f: Finding, fix: Exclude<FixAction, { kind: "manual" }>): string {
  switch (fix.kind) {
    case "stop-process": {
      const effect =
        fix.app === "unknown"
          ? "The PluginOS tools of the app that started it stop until that app is restarted."
          : `${fix.app}'s PluginOS tools stop until ${fix.app} is restarted.`;
      return `${f.message} Stop it? ${effect} [y/N]`;
    }
    case "remove-file":
      return `${f.message} Remove ${fix.path}? [y/N]`;
    case "remove-dir":
      return `${f.message} Remove ${fix.path}? [y/N]`;
    case "rewrite-pin":
      return `${f.message} Change ${fix.from} to ${fix.to} in ${fix.file} (a backup copy is kept next to it)? [y/N]`;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ stop-process

async function stopProcesses(pids: number[], psOutput?: string): Promise<void> {
  // Re-check right before signalling: every pid must still be a pre-1.0
  // PluginOS. Checked all first, so a refusal signals none of them.
  const procs = await listPluginosProcesses(psOutput);
  for (const pid of pids) {
    const proc = procs.find((p) => p.pid === pid);
    if (!proc) throw new FixError(`pid ${pid} is no longer a PluginOS server`);
    if (proc.version === null || majorOf(proc.version) >= 1) {
      throw new FixError(`pid ${pid} is not a pre-1.0 PluginOS server; left alone`);
    }
  }
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "unknown error";
      if (code === "ESRCH") continue; // already gone with its parent
      throw new FixError(`could not stop pid ${pid} (${code})`);
    }
  }
}

// ------------------------------------------------------- remove file / dir

async function removeLegacyFile(path: string, home: string): Promise<void> {
  const p = resolve(path);
  if (dirname(p) !== resolve(home, ".pluginos") || !LEGACY_FILE_NAMES.includes(basename(p))) {
    throw new FixError(`${path} is not a pre-1.0 PluginOS file; left alone`);
  }
  await unlink(p);
}

async function removeNpxDir(path: string, home: string, psOutput?: string): Promise<void> {
  const p = resolve(path);
  const roots = npxRoots(home).map((r) => resolve(r));
  if (
    !roots.includes(dirname(p)) ||
    !(await exists(join(p, "node_modules", "pluginos", "package.json")))
  ) {
    throw new FixError(`${path} is not an npx copy of PluginOS; left alone`);
  }
  // Any process (not only recognised PluginOS ones) whose command line uses the dir.
  const table = psOutput ?? (await readPs());
  if (table.split("\n").some((line) => line.includes(p))) {
    throw new FixError(`a running process uses ${path}; left alone`);
  }
  await rm(p, { recursive: true, force: true });
}

// ------------------------------------------------------------- rewrite-pin

/** Index just past the JSON whitespace starting at `i`. */
function ws(raw: string, i: number): number {
  while (i < raw.length && /\s/.test(raw[i])) i++;
  return i;
}

/** End index (exclusive) of the JSON string token starting at `i`. */
function endOfString(raw: string, i: number): number {
  for (let j = i + 1; j < raw.length; j++) {
    if (raw[j] === "\\") j++;
    else if (raw[j] === '"') return j + 1;
  }
  throw new FixError("unterminated string");
}

/** End index (exclusive) of the JSON value starting at `i` (input is known-valid JSON). */
function endOfValue(raw: string, i: number): number {
  const c = raw[i];
  if (c === '"') return endOfString(raw, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    for (let j = i; j < raw.length; j++) {
      const d = raw[j];
      if (d === '"') j = endOfString(raw, j) - 1;
      else if (d === "{" || d === "[") depth++;
      else if (d === "}" || d === "]") {
        depth--;
        if (depth === 0) return j + 1;
      }
    }
    throw new FixError("unbalanced JSON");
  }
  let j = i;
  while (j < raw.length && !/[\s,}\]]/.test(raw[j])) j++;
  return j;
}

/**
 * [start, end) of the value at `path` in the raw JSON text, so exactly that
 * token can be replaced and every other byte kept. For duplicate keys the
 * last one wins, as in JSON.parse.
 */
export function locateJsonValue(raw: string, path: string[]): [number, number] | null {
  let i = ws(raw, 0);
  for (const step of path) {
    const open = raw[i];
    let found = -1;
    if (open === "{") {
      i = ws(raw, i + 1);
      while (raw[i] !== "}") {
        const keyEnd = endOfString(raw, i);
        const key = JSON.parse(raw.slice(i, keyEnd)) as string;
        const valStart = ws(raw, ws(raw, keyEnd) + 1); // skip ':'
        if (key === step) found = valStart;
        i = ws(raw, endOfValue(raw, valStart));
        if (raw[i] === ",") i = ws(raw, i + 1);
      }
    } else if (open === "[") {
      const want = Number(step);
      i = ws(raw, i + 1);
      for (let n = 0; raw[i] !== "]"; n++) {
        if (n === want) found = i;
        i = ws(raw, endOfValue(raw, i));
        if (raw[i] === ",") i = ws(raw, i + 1);
      }
    } else {
      return null;
    }
    if (found < 0) return null;
    i = found;
  }
  return [i, endOfValue(raw, i)];
}

function parseOrRefuse(raw: string, file: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // Never surface the SyntaxError: V8 quotes a snippet of the file.
    throw new FixError(`${file} is not valid JSON right now; run doctor again`);
  }
}

async function rewritePin(
  fix: Extract<FixAction, { kind: "rewrite-pin" }>,
  backups: Map<string, string>,
  beforeCommit?: (file: string) => Promise<void>
): Promise<void> {
  if (!PIN_FILES.has(basename(fix.file))) {
    throw new FixError(`${fix.file} is not an MCP config file`);
  }
  if (!/pluginos/i.test(fix.from) || !/^pluginos@[\w.^~-]+$/i.test(fix.to)) {
    throw new FixError("not a PluginOS pin");
  }
  const changed = new FixError(`${fix.file} changed since the scan; run doctor again`);
  // A dotfile-managed config is often a symlink: edit the file it points to
  // (temp file, backup and rename all next to it) so the link stays a link.
  const real = await realpath(fix.file);
  const raw = await readFile(real, "utf8");
  const json = parseOrRefuse(raw, fix.file);
  let node: unknown = json;
  for (const key of fix.jsonPath) {
    node =
      typeof node === "object" && node !== null
        ? (node as Record<string, unknown>)[key]
        : undefined;
  }
  if (node !== fix.from) throw changed;
  const span = locateJsonValue(raw, fix.jsonPath);
  if (!span || raw.slice(span[0], span[1]) !== JSON.stringify(fix.from)) {
    throw new FixError(`could not find the pin in ${fix.file}; edit it by hand`);
  }
  const next = raw.slice(0, span[0]) + JSON.stringify(fix.to) + raw.slice(span[1]);

  // One backup per file per run; never overwrite an existing file.
  if (!backups.has(real)) {
    let bak = `${real}.pluginos-doctor-${Date.now()}.bak`;
    for (let n = 1; await exists(bak); n++) {
      bak = `${real}.pluginos-doctor-${Date.now()}-${n}.bak`;
    }
    await copyFile(real, bak);
    backups.set(real, bak);
  }

  // Atomic replace: temp file in the same dir, re-check the original, rename.
  const tmp = `${real}.tmp-${process.pid}`;
  try {
    const { mode } = await stat(real);
    await writeFile(tmp, next, { mode });
    if (beforeCommit) await beforeCommit(real);
    if ((await readFile(real, "utf8")) !== raw) throw changed;
    await rename(tmp, real);
  } finally {
    await rm(tmp, { force: true });
  }
}

// --------------------------------------------------------------- applyFixes

/**
 * Ask once per finding with a fix (manual steps are printed, not asked) and
 * apply the ones the user accepts. Every action re-checks its own limits.
 */
export async function applyFixes(
  findings: Finding[],
  ask: (q: string) => Promise<boolean>,
  opts: ApplyOptions = {}
): Promise<FixResult[]> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const home = opts.home ?? homedir();
  const backups = new Map<string, string>();
  const results: FixResult[] = [];
  for (const f of findings) {
    const fix = f.fix;
    if (!fix) continue;
    if (fix.kind === "manual") {
      log(f.message);
      for (const step of fix.steps) log(`  - ${step}`);
      results.push({ id: f.id, applied: false });
      continue;
    }
    if (!(await ask(question(f, fix)))) {
      results.push({ id: f.id, applied: false });
      continue;
    }
    try {
      switch (fix.kind) {
        case "stop-process":
          await stopProcesses(fix.pids, opts.psOutput);
          break;
        case "remove-file":
          await removeLegacyFile(fix.path, home);
          break;
        case "remove-dir":
          await removeNpxDir(fix.path, home, opts.psOutput);
          break;
        case "rewrite-pin":
          await rewritePin(fix, backups, opts.beforeCommit);
          break;
      }
      results.push({ id: f.id, applied: true });
    } catch (err) {
      const error =
        err instanceof FixError
          ? err.message
          : `failed (${(err as NodeJS.ErrnoException)?.code ?? "unexpected error"})`;
      results.push({ id: f.id, applied: false, error });
    }
  }
  return results;
}
