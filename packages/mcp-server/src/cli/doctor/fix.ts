/* eslint-disable no-console -- CLI module prints manual steps */
import { copyFile, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { listPluginosProcesses } from "../../diagnose/processes.js";
import { LEGACY_FILE_NAMES, majorOf, type FixAction, type Finding } from "./collect.js";

export interface FixResult {
  id: string;
  applied: boolean;
  error?: string;
}

export interface ApplyOptions {
  /** `ps` output for the pre-stop version check; tests inject it. */
  psOutput?: string;
  log?: (line: string) => void;
}

const PIN_FILES = new Set(["claude_desktop_config.json", ".claude.json", ".mcp.json"]);

function question(f: Finding, fix: Exclude<FixAction, { kind: "manual" }>): string {
  switch (fix.kind) {
    case "stop-process":
      return `${f.message} Stop it? [y/N]`;
    case "remove-file":
      return `${f.message} Remove ${fix.path}? [y/N]`;
    case "remove-dir":
      return `${f.message} Remove ${fix.path}? [y/N]`;
    case "rewrite-pin":
      return `${f.message} Change ${fix.from} to ${fix.to} in ${fix.file} (the old file is kept as ${basename(fix.file)}.bak)? [y/N]`;
  }
}

async function stopProcess(pid: number, psOutput?: string): Promise<void> {
  // Re-check right before signalling: the pid must still be a pre-1.0 PluginOS.
  const proc = (await listPluginosProcesses(psOutput)).find((p) => p.pid === pid);
  if (!proc) throw new Error(`pid ${pid} is no longer a PluginOS server`);
  if (proc.version === null || majorOf(proc.version) >= 1) {
    throw new Error(`pid ${pid} is not a pre-1.0 PluginOS server; left alone`);
  }
  process.kill(pid, "SIGTERM");
}

async function removeLegacyFile(path: string): Promise<void> {
  const p = resolve(path);
  if (!LEGACY_FILE_NAMES.includes(basename(p)) || basename(dirname(p)) !== ".pluginos") {
    throw new Error(`${path} is not a pre-1.0 PluginOS file; left alone`);
  }
  await unlink(p);
}

async function removeNpxDir(path: string): Promise<void> {
  const p = resolve(path);
  if (basename(dirname(p)) !== "_npx") {
    throw new Error(`${path} is not an npx cache entry; left alone`);
  }
  await rm(p, { recursive: true, force: true });
}

async function rewritePin(fix: Extract<FixAction, { kind: "rewrite-pin" }>): Promise<void> {
  if (!PIN_FILES.has(basename(fix.file))) throw new Error(`${fix.file} is not an MCP config file`);
  if (!/pluginos/i.test(fix.from) || !/^pluginos@/i.test(fix.to)) {
    throw new Error("not a PluginOS pin");
  }
  const raw = await readFile(fix.file, "utf8");
  const json = JSON.parse(raw) as unknown;
  let node: unknown = json;
  for (const key of fix.jsonPath.slice(0, -1)) {
    node = (node as Record<string, unknown> | undefined)?.[key];
  }
  const last = fix.jsonPath[fix.jsonPath.length - 1];
  const holder = node as Record<string, unknown> | undefined;
  if (!holder || holder[last] !== fix.from) {
    throw new Error(`${fix.file} changed since the scan; run doctor again`);
  }
  // Keep the file's own formatting when the old spec occurs exactly once.
  const needle = JSON.stringify(fix.from);
  const count = raw.split(needle).length - 1;
  let next: string;
  if (count === 1) {
    next = raw.replace(needle, () => JSON.stringify(fix.to));
  } else {
    holder[last] = fix.to;
    next = JSON.stringify(json, null, 2) + (raw.endsWith("\n") ? "\n" : "");
  }
  await copyFile(fix.file, `${fix.file}.bak`);
  await writeFile(fix.file, next);
}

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
          await stopProcess(fix.pid, opts.psOutput);
          break;
        case "remove-file":
          await removeLegacyFile(fix.path);
          break;
        case "remove-dir":
          await removeNpxDir(fix.path);
          break;
        case "rewrite-pin":
          await rewritePin(fix);
          break;
      }
      results.push({ id: f.id, applied: true });
    } catch (err) {
      results.push({ id: f.id, applied: false, error: (err as Error).message });
    }
  }
  return results;
}
