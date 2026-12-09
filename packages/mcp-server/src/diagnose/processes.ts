import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { detectHostApp } from "../sessions/host-app.js";

export interface PluginosProcess {
  pid: number;
  /** Parent pid, so the processes of one app's server can be grouped. */
  ppid: number;
  version: string | null;
  parentApp: string;
  command: string;
}

const MAX_DEPTH = 6;

interface PsRow {
  pid: number;
  ppid: number;
  command: string;
}

/** Raw `ps -axo pid,ppid,command` output ("" on Windows or failure). */
export function readPs(): Promise<string> {
  if (process.platform === "win32") return Promise.resolve("");
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-axo", "pid,ppid,command"],
      { encoding: "utf8", timeout: 2000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve(err ? "" : stdout)
    );
  });
}

function parsePs(out: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
  }
  return rows;
}

/** A command that runs the pluginos package (npx spec or installed path). */
const PKG_SPEC = /(?:^|[\s/])pluginos@(\d+\.\d+\.\d+[\w.+-]*)/;
const PKG_DIR = /(\S*\/node_modules\/pluginos)\//;

function versionOf(command: string): string | null {
  const spec = PKG_SPEC.exec(command);
  if (spec) return spec[1];
  const dir = PKG_DIR.exec(command);
  if (dir) {
    try {
      const pkg = JSON.parse(readFileSync(`${dir[1]}/package.json`, "utf8")) as {
        version?: unknown;
      };
      if (typeof pkg.version === "string") return pkg.version;
    } catch {
      // unreadable cache entry: version stays unknown
    }
  }
  return null;
}

function isPluginos(command: string): boolean {
  return PKG_SPEC.test(command) || PKG_DIR.test(command);
}

/**
 * PluginOS processes on this machine, from `ps -axo pid,ppid,command`
 * (pass `psOutput` in tests). The host app of each is derived from its
 * ancestors in the same listing, so no per-process shell-out.
 */
export async function listPluginosProcesses(psOutput?: string): Promise<PluginosProcess[]> {
  const rows = parsePs(psOutput ?? (await readPs()));
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const result: PluginosProcess[] = [];
  for (const row of rows) {
    if (row.pid === process.pid || !isPluginos(row.command)) continue;
    const ancestry: string[] = [];
    let ppid = row.ppid;
    for (let i = 0; i < MAX_DEPTH && ppid > 1; i++) {
      const parent = byPid.get(ppid);
      if (!parent) break;
      ancestry.push(parent.command);
      ppid = parent.ppid;
    }
    result.push({
      pid: row.pid,
      ppid: row.ppid,
      version: versionOf(row.command),
      parentApp: detectHostApp(ancestry),
      command: row.command,
    });
  }
  return result;
}
