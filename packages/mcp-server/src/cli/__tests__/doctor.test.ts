import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectReport, type DoctorReport, type Finding } from "../doctor/collect.js";
import { applyFixes } from "../doctor/fix.js";
import { runDoctor } from "../doctor/index.js";

// Ports >= 9810 only: never touch the real 9499-9510 range.
const NET = { portRange: [9810, 9810] as [number, number], controlPort: 9811 };

const PS = `  PID  PPID COMMAND
   20     1 /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve
   21    20 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.5.0
   30     1 /usr/local/bin/node /x/node_modules/.bin/npx -y pluginos@1.2.0
`;

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

let home: string;
let appSupport: string;
let cwd: string;

async function buildFixture(): Promise<void> {
  for (const [name, extVersion] of [
    ["Claude", "0.8.0"],
    ["Steve", "0.5.0"],
  ]) {
    await writeJson(
      join(
        appSupport,
        name,
        "Claude Extensions",
        "local.dxt.dimitrios-arapis.pluginos",
        "manifest.json"
      ),
      { name: "pluginos", version: extVersion }
    );
    await writeJson(join(appSupport, name, "claude_desktop_config.json"), {
      mcpServers: {
        pluginos: { command: "npx", args: ["-y", "pluginos@0.8.1"] },
        "acme-tools": { command: "npx", args: ["acme-mcp"], env: { API_KEY: "secret" } },
      },
    });
  }
  // An unrelated app-support dir must not count as a profile.
  await mkdir(join(appSupport, "SomethingElse"), { recursive: true });
  await writeJson(
    join(home, ".npm", "_npx", "abc123", "node_modules", "pluginos", "package.json"),
    {
      name: "pluginos",
      version: "0.5.0",
    }
  );
  await mkdir(join(home, ".pluginos", "v1"), { recursive: true });
  await writeFile(join(home, ".pluginos", "server.pid.lock"), "");
  await writeFile(join(home, ".pluginos", "v1", "daemon.json"), "{}");
}

function collect(currentVersion: string, psOutput = PS): Promise<DoctorReport> {
  return collectReport({ home, appSupportDir: appSupport, psOutput, currentVersion, cwd, ...NET });
}

let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "pluginos-doctor-home-"));
  appSupport = await mkdtemp(join(tmpdir(), "pluginos-doctor-appsupport-"));
  cwd = await mkdtemp(join(tmpdir(), "pluginos-doctor-cwd-"));
  await buildFixture();
  log = vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  log.mockRestore();
  vi.restoreAllMocks();
  for (const d of [home, appSupport, cwd]) await rm(d, { recursive: true, force: true });
});

describe("collectReport", () => {
  it("lists both desktop profiles, their pins, the npx copy and the legacy lock", async () => {
    const r = await collect("0.8.1");
    const profiles = r.desktopProfiles.map((p) => [p.name, p.extensionVersion, p.configEntries]);
    expect(profiles).toEqual([
      ["Claude", "0.8.0", [{ key: "pluginos", spec: "pluginos@0.8.1" }]],
      ["Steve", "0.5.0", [{ key: "pluginos", spec: "pluginos@0.8.1" }]],
    ]);
    const twoEntries = r.findings.filter((f) => f.message.includes("two PluginOS entries"));
    expect(twoEntries).toHaveLength(2);
    expect(twoEntries.every((f) => f.severity === "warn")).toBe(true);
    expect(r.legacyFiles.some((f) => f.endsWith("server.pid.lock"))).toBe(true);
    expect(r.legacyFiles.some((f) => f.includes(`${join(".pluginos", "v1")}`))).toBe(false);
    expect(r.npxCopies.map((c) => c.version)).toContain("0.5.0");
  });

  it("flags pins below the current major as errors with the right fix kind", async () => {
    const r = await collect("1.0.0");
    const errors = r.findings.filter((f) => f.severity === "error");
    const pins = errors.filter((f) => f.fix?.kind === "rewrite-pin");
    const manual = errors.filter((f) => f.fix?.kind === "manual");
    expect(pins).toHaveLength(2);
    expect(manual).toHaveLength(2);
  });

  it("never offers to stop a 1.x process", async () => {
    const r = await collect("1.0.0");
    const stops = r.findings.filter((f) => f.fix?.kind === "stop-process");
    expect(stops.map((f) => (f.fix as { pid: number }).pid)).toEqual([21]);
  });

  it("reports only pluginos entries: no other servers, no env values", async () => {
    const r = await collect("1.0.0");
    const json = JSON.stringify(r);
    expect(json).not.toContain("acme");
    expect(json).not.toContain("secret");
    expect(json).not.toContain("API_KEY");
  });

  it("reads Claude Code entries from ~/.claude.json, .mcp.json and the plugin cache", async () => {
    await writeJson(join(home, ".claude.json"), {
      mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos@0.7.0"] } },
      projects: {
        "/some/project": {
          mcpServers: { figma: { command: "npx", args: ["pluginos@0.6.0"], env: { T: "secret" } } },
        },
      },
    });
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: { pos: { command: "npx", args: ["pluginos@latest"] } },
    });
    await writeJson(
      join(home, ".claude", "plugins", "cache", "mkt", "pluginos", "0.8.1", ".mcp.json"),
      {
        mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos@0.8.1"] } },
      }
    );
    const r = await collect("1.0.0");
    expect(r.claudeCode.map((c) => c.spec).sort()).toEqual([
      "pluginos@0.6.0",
      "pluginos@0.7.0",
      "pluginos@0.8.1",
      "pluginos@latest",
    ]);
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});

describe("applyFixes", () => {
  async function pinFinding(): Promise<{ finding: Finding; file: string }> {
    const r = await collect("1.0.0");
    const finding = r.findings.find(
      (f) => f.fix?.kind === "rewrite-pin" && f.fix.file.includes(join("Steve", ""))
    );
    expect(finding).toBeDefined();
    return { finding: finding!, file: join(appSupport, "Steve", "claude_desktop_config.json") };
  }

  it("rewrites the pin after a yes and keeps a .bak", async () => {
    const { finding, file } = await pinFinding();
    const before = await readFile(file, "utf8");
    const results = await applyFixes([finding], async () => true);
    expect(results).toEqual([{ id: finding.id, applied: true }]);
    const after = await readFile(file, "utf8");
    expect(after).toContain("pluginos@1.0.0");
    expect(after).not.toContain("pluginos@0.8.1");
    expect(after).toContain("secret"); // other servers untouched
    expect(await readFile(`${file}.bak`, "utf8")).toBe(before);
  });

  it("leaves the file alone after a no", async () => {
    const { finding, file } = await pinFinding();
    const before = await readFile(file, "utf8");
    const results = await applyFixes([finding], async () => false);
    expect(results).toEqual([{ id: finding.id, applied: false }]);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await exists(`${file}.bak`)).toBe(false);
  });

  it("sends SIGTERM only to a pre-1.0 process", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const findings: Finding[] = [
      { id: "a", severity: "warn", message: "old", fix: { kind: "stop-process", pid: 21 } },
      { id: "b", severity: "warn", message: "new", fix: { kind: "stop-process", pid: 30 } },
    ];
    const results = await applyFixes(findings, async () => true, { psOutput: PS });
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(21, "SIGTERM");
    expect(results[0].applied).toBe(true);
    expect(results[1].applied).toBe(false);
  });

  it("removes the legacy lock but refuses anything under v1/", async () => {
    const lock = join(home, ".pluginos", "server.pid.lock");
    const v1 = join(home, ".pluginos", "v1", "daemon.json");
    const results = await applyFixes(
      [
        { id: "lock", severity: "warn", message: "lock", fix: { kind: "remove-file", path: lock } },
        { id: "v1", severity: "warn", message: "v1", fix: { kind: "remove-file", path: v1 } },
      ],
      async () => true
    );
    expect(await exists(lock)).toBe(false);
    expect(await exists(v1)).toBe(true);
    expect(results[1].applied).toBe(false);
  });

  it("prints manual steps without asking", async () => {
    const ask = vi.fn(async () => true);
    const results = await applyFixes(
      [{ id: "m", severity: "error", message: "m", fix: { kind: "manual", steps: ["Do X"] } }],
      ask
    );
    expect(ask).not.toHaveBeenCalled();
    expect(results).toEqual([{ id: "m", applied: false }]);
  });
});

describe("runDoctor", () => {
  const deps = (): Parameters<typeof runDoctor>[1] => ({
    home,
    appSupportDir: appSupport,
    psOutput: PS,
    currentVersion: "1.0.0",
    cwd,
    ...NET,
  });

  it("--json prints a parseable DoctorReport without the word kill", async () => {
    const code = await runDoctor(["--json"], deps());
    const out = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    const report = JSON.parse(out) as DoctorReport;
    expect(report.desktopProfiles.map((p) => p.name)).toEqual(["Claude", "Steve"]);
    expect(Array.isArray(report.findings)).toBe(true);
    for (const f of report.findings) expect(f.message).not.toMatch(/kill/i);
    expect(code).toBe(1); // error findings remain
  });

  it("text report names both profiles and leaks no other server", async () => {
    await runDoctor([], deps());
    const out = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(out).toContain("Claude");
    expect(out).toContain("Steve");
    expect(out).toContain("server.pid.lock");
    expect(out).not.toContain("acme");
    expect(out).not.toContain("secret");
    expect(out).not.toMatch(/kill/i);
  });

  it("exits 0 when nothing is wrong", async () => {
    await rm(appSupport, { recursive: true, force: true });
    await mkdir(appSupport);
    await rm(join(home, ".pluginos", "server.pid.lock"));
    await rm(join(home, ".npm"), { recursive: true });
    const code = await runDoctor([], { ...deps(), psOutput: "" });
    expect(code).toBe(0);
  });
});
