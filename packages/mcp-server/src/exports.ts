import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { stateDirV1 } from "./control/paths.js";

/** A file an op returned as `_file` (base64 data). */
export interface ExportFile {
  data: string;
  mimeType: string;
  name: string;
}

export interface WrittenExport {
  path: string;
  bytes: number;
  mimeType: string;
}

const NAME_MAX = 80;
const COLLISION_MAX = 1000;

/** Where exported files land: `<stateDirV1>/exports` (the daemon's dir, never a caller path). */
export function exportsDir(): string {
  return join(stateDirV1(), "exports");
}

/** A file name from `name`: only `[A-Za-z0-9._ -]` (others `_`), no leading dot, max 80 chars. */
export function sanitizeExportName(name: string): string {
  let s = String(name).replace(/[^A-Za-z0-9._ -]/g, "_");
  s = s.replace(/^\.+/, "").trim();
  if (s.length > NAME_MAX) {
    // Keep the extension when it is short.
    const dot = s.lastIndexOf(".");
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : "";
    s = s.slice(0, NAME_MAX - ext.length) + ext;
  }
  return s.replace(/^\.+/, "") || "export";
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** `base` with `-n` before its extension. */
function numbered(base: string, n: number): string {
  if (n === 1) return base;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? `${base.slice(0, dot)}-${n}${base.slice(dot)}` : `${base}-${n}`;
}

/**
 * Decode `file.data` and write it under exportsDir() as
 * `YYYYMMDD-HHMMSS-<sanitized name>`; never overwrites (`-2`, `-3`... on a clash).
 */
export function writeExport(file: ExportFile, now: Date = new Date()): WrittenExport {
  const dir = resolve(exportsDir());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const buf = Buffer.from(file.data, "base64");
  const base = `${stamp(now)}-${sanitizeExportName(file.name)}`;
  for (let n = 1; n <= COLLISION_MAX; n++) {
    const path = resolve(dir, numbered(base, n));
    if (!path.startsWith(dir + sep)) throw new Error("export path escapes the exports dir");
    try {
      writeFileSync(path, buf, { flag: "wx", mode: 0o600 });
      return { path, bytes: buf.length, mimeType: file.mimeType };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
  }
  throw new Error(`too many exports named "${base}"`);
}
