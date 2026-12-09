/* eslint-disable no-console -- CLI module emits user-facing stdout messages */
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { getPackageVersion } from "../../version.js";
import { applyFixes } from "./fix.js";
import { collectReport, type CollectOptions, type DoctorReport } from "./collect.js";

export interface DoctorDeps extends Partial<CollectOptions> {
  ask?: (q: string) => Promise<boolean>;
}

function defaultAppSupportDir(home: string): string {
  if (process.platform === "darwin") return join(home, "Library", "Application Support");
  if (process.platform === "win32") return process.env.APPDATA ?? join(home, "AppData", "Roaming");
  return process.env.XDG_CONFIG_HOME ?? join(home, ".config");
}

async function readlineAsk(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${q} `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function printReport(r: DoctorReport, current: string, home: string): void {
  const tilde = (p: string): string => (p.startsWith(home) ? `~${p.slice(home.length)}` : p);
  const out = (s = ""): void => console.log(s);

  out(`PluginOS doctor (this is PluginOS ${current})`);
  out();
  out("Claude desktop apps");
  if (r.desktopProfiles.length === 0) out("  none found");
  for (const p of r.desktopProfiles) {
    out(`  ${p.name}  (${tilde(p.dir)})`);
    out(`    extension: ${p.extensionVersion ?? "none"}`);
    if (p.configEntries.length === 0) out("    config:    no PluginOS entry");
    for (const e of p.configEntries) out(`    config:    "${e.key}" -> ${e.spec}`);
  }
  out();
  out("Claude Code");
  if (r.claudeCode.length === 0) out("  no PluginOS entries");
  for (const c of r.claudeCode) out(`  ${c.spec}  (${tilde(c.file)})`);
  out();
  out("Servers");
  const d = r.diagnosis;
  out(
    d.daemon
      ? `  1.x server: PluginOS ${d.daemon.packageVersion}, plugin port ${d.daemon.pluginPort ?? "none yet"}`
      : "  1.x server: not running"
  );
  for (const s of d.legacyServers) {
    const plugin =
      s.pluginConnected === null ? "" : s.pluginConnected ? ", plugin connected" : ", no plugin";
    out(`  pre-1.0 server: PluginOS ${s.serverVersion} on port ${s.port}${plugin}`);
  }
  if (d.processes.length === 0) out("  no PluginOS processes");
  for (const p of d.processes) {
    const by = p.parentApp === "unknown" ? "" : `, started by ${p.parentApp}`;
    out(`  pid ${p.pid}: PluginOS ${p.version ?? "(unknown version)"}${by}`);
  }
  out();
  out("npx copies");
  if (r.npxCopies.length === 0) out("  none");
  for (const c of r.npxCopies) out(`  ${c.version}  (${tilde(c.dir)})`);
  out();
  out("Pre-1.0 files");
  if (r.legacyFiles.length === 0) out("  none");
  for (const f of r.legacyFiles) out(`  ${tilde(f)}`);
  out();
  out("Findings");
  if (r.findings.length === 0) out("  nothing to fix");
  const order = { error: 0, warn: 1, info: 2 } as const;
  const sorted = [...r.findings].sort((a, b) => order[a.severity] - order[b.severity]);
  for (const f of sorted) {
    out(`  ${f.severity.toUpperCase().padEnd(5)} ${f.message}`);
    if (f.fix?.kind === "manual") for (const s of f.fix.steps) out(`        - ${s}`);
  }
  const errors = r.findings.filter((f) => f.severity === "error").length;
  const fixable = r.findings.filter((f) => f.fix && f.fix.kind !== "manual").length;
  out();
  out(
    `${errors} error(s), ${r.findings.length - errors} other finding(s).` +
      (fixable > 0 ? " Run `npx pluginos doctor --fix` to repair them one by one." : "")
  );
}

/** `pluginos doctor [--fix | --json]`. Exit 0 when no error findings remain. */
export async function runDoctor(args: string[], deps: DoctorDeps = {}): Promise<number> {
  const unknown = args.filter((a) => a !== "--fix" && a !== "--json");
  if (unknown.length > 0 || (args.includes("--fix") && args.includes("--json"))) {
    console.log("usage: pluginos doctor [--fix | --json]");
    return 2;
  }
  const home = deps.home ?? homedir();
  const current = deps.currentVersion ?? getPackageVersion();
  const opts: CollectOptions = {
    home,
    appSupportDir: deps.appSupportDir ?? defaultAppSupportDir(home),
    psOutput: deps.psOutput,
    currentVersion: current,
    portRange: deps.portRange,
    controlPort: deps.controlPort,
    cwd: deps.cwd,
  };

  let report = await collectReport(opts);
  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report, current, home);
    if (args.includes("--fix") && report.findings.some((f) => f.fix)) {
      console.log();
      const results = await applyFixes(report.findings, deps.ask ?? readlineAsk, {
        psOutput: deps.psOutput,
      });
      for (const r of results) if (r.error) console.log(`  not applied: ${r.error}`);
      const applied = results.filter((r) => r.applied).length;
      console.log(`${applied} fix(es) applied.`);
      report = await collectReport(opts);
    }
  }
  return report.findings.some((f) => f.severity === "error") ? 1 : 0;
}
