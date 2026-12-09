import { request } from "node:http";
import type { DiscoveryInfo } from "@pluginos/shared";
import { probeControl } from "../control/control-port.js";
import { getPackageVersion } from "../version.js";
import { listPluginosProcesses, type PluginosProcess } from "./processes.js";

export interface LegacyServer {
  port: number;
  serverVersion: string;
  pluginConnected: boolean | null;
}

export interface Diagnosis {
  daemon: DiscoveryInfo | null;
  legacyServers: LegacyServer[];
  processes: PluginosProcess[];
  advice: string[];
}

export interface DiagnoseOptions {
  portRange: [number, number];
  controlPort: number;
  /** `ps -axo pid,ppid,command` output; tests inject it. */
  psOutput?: string;
  /** Version considered current (older servers get advice). */
  currentVersion?: string;
}

const PROBE_TIMEOUT_MS = 300;
const DOCTOR = "npx pluginos doctor";

/** GET /state.json over HTTP (never the file): a pre-1.0 server's state. */
function probeLegacy(port: number): Promise<LegacyServer | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: LegacyServer | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const req = request({ host: "127.0.0.1", port, path: "/state.json", method: "GET" }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return done(null);
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        body += c;
        if (body.length > 64 * 1024) {
          req.destroy();
          done(null);
        }
      });
      res.on("end", () => {
        try {
          const j = JSON.parse(body) as Record<string, unknown>;
          if (j.version === 1 && typeof j.serverVersion === "string") {
            done({
              port,
              serverVersion: j.serverVersion,
              pluginConnected: typeof j.pluginConnected === "boolean" ? j.pluginConnected : null,
            });
          } else done(null);
        } catch {
          done(null);
        }
      });
      res.on("error", () => done(null));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(null);
    }, PROBE_TIMEOUT_MS);
    req.on("error", () => done(null));
    req.end();
  });
}

function olderThan(a: string, b: string): boolean {
  const pa = a.split(/[.+-]/).map(Number);
  const pb = b.split(/[.+-]/).map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y;
  }
  return false;
}

/** Below 1.0: a server the 1.x plugin ignores. Mixed 1.x versions are supported. */
function isPre1(version: string): boolean {
  return (Number(version.split(".")[0]) || 0) < 1;
}

function buildAdvice(legacy: LegacyServer[], procs: PluginosProcess[], current: string): string[] {
  const advice = new Set<string>();
  const sentence = (app: string, version: string): string =>
    app === "unknown"
      ? `A PluginOS ${version} server from an installed extension is running. Update or remove that extension, then run: ${DOCTOR}`
      : `${app} runs PluginOS ${version} from its installed extension. Update or remove that extension, then run: ${DOCTOR}`;
  for (const p of procs) {
    if (p.version && isPre1(p.version) && olderThan(p.version, current)) {
      advice.add(sentence(p.parentApp, p.version));
    }
  }
  for (const s of legacy) {
    const owned = procs.some((p) => p.version === s.serverVersion);
    if (!owned && isPre1(s.serverVersion) && olderThan(s.serverVersion, current)) {
      advice.add(
        `A PluginOS ${s.serverVersion} server is listening on port ${s.port}. Update or remove the extension that launches it, then run: ${DOCTOR}`
      );
    }
  }
  return [...advice];
}

/** Find out which PluginOS servers are around and why a file may be unreachable. */
export async function diagnose(opts: DiagnoseOptions): Promise<Diagnosis> {
  const [min, max] = opts.portRange;
  const ports: number[] = [];
  for (let p = min; p <= max; p++) ports.push(p);
  const [control, legacy] = await Promise.all([
    probeControl(opts.controlPort, PROBE_TIMEOUT_MS),
    Promise.all(ports.map(probeLegacy)),
  ]);
  const legacyServers = legacy.filter((s): s is LegacyServer => s !== null);
  const processes = await listPluginosProcesses(opts.psOutput);
  return {
    daemon: control && control !== "foreign" ? control : null,
    legacyServers,
    processes,
    advice: buildAdvice(legacyServers, processes, opts.currentVersion ?? getPackageVersion()),
  };
}

/** `diagnose` at most once per `ttlMs` (default 10 s); concurrent callers share a run. */
export function createDiagnoser(
  opts: DiagnoseOptions,
  ttlMs = 10_000,
  now: () => number = Date.now
): () => Promise<Diagnosis> {
  let cached: { at: number; value: Promise<Diagnosis> } | null = null;
  return () => {
    if (!cached || now() - cached.at >= ttlMs) {
      cached = { at: now(), value: diagnose(opts) };
    }
    return cached.value;
  };
}
