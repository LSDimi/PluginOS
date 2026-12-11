import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  readFile,
  readdir,
  access,
  lstat,
  readlink,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  collectReport,
  type DoctorReport,
  type Finding,
  type FixAction,
} from "../doctor/collect.js";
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
    expect(stops.map((f) => (f.fix as { pids: number[] }).pids)).toEqual([[21]]);
  });

  it("groups the processes of one app's 0.x server into one stop prompt", async () => {
    const pkgJs = join(
      home,
      ".npm",
      "_npx",
      "abc123",
      "node_modules",
      "pluginos",
      "dist",
      "index.js"
    );
    const ps = `  PID  PPID COMMAND
   20     1 /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve
   21    20 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.5.0
   22    21 npm exec pluginos@0.5.0
   23    22 /usr/local/bin/node ${pkgJs}
   30     1 /usr/local/bin/node /x/node_modules/.bin/npx -y pluginos@1.2.0
`;
    const r = await collect("1.0.0", ps);
    const stops = r.findings.filter((f) => f.fix?.kind === "stop-process");
    expect(stops).toHaveLength(1);
    const fix = stops[0].fix as Extract<FixAction, { kind: "stop-process" }>;
    expect([...fix.pids].sort()).toEqual([21, 22, 23]);
    expect(stops[0].message).toContain("Steve");

    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const asked: string[] = [];
    const results = await applyFixes(
      stops,
      async (q) => {
        asked.push(q);
        return true;
      },
      { home, psOutput: ps }
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("Steve's PluginOS tools stop until Steve is restarted");
    expect(asked[0]).not.toMatch(/kill/i);
    expect(results[0].applied).toBe(true);
    expect(kill.mock.calls.map((c) => c[0]).sort()).toEqual([21, 22, 23]);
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

describe("doctor fix round (D2-D4)", () => {
  const EXT_ID = "local.dxt.dimitrios-arapis.pluginos";

  async function disableExtension(profile: string): Promise<void> {
    await writeJson(join(appSupport, profile, "Claude Extensions Settings", `${EXT_ID}.json`), {
      isEnabled: false,
      userConfig: { apiKey: "sk-super-secret" },
    });
  }

  it("D2: a disabled extension yields one info finding, no duplicate warning, no staleness error", async () => {
    await disableExtension("Steve");
    const r = await collect("1.0.0");
    const steve = r.desktopProfiles.find((p) => p.name === "Steve");
    expect(steve?.extensionVersion).toBe("0.5.0");
    expect(steve?.extensionEnabled).toBe(false);
    const claude = r.desktopProfiles.find((p) => p.name === "Claude");
    expect(claude?.extensionEnabled).toBe(true);
    const mine = r.findings.filter((f) => f.id.includes("Steve") && f.id.startsWith("desktop-"));
    expect(mine.some((f) => f.message.includes("two PluginOS entries"))).toBe(false);
    expect(mine.some((f) => f.id.startsWith("desktop-extension:"))).toBe(false);
    const off = r.findings.filter((f) => f.id === "desktop-extension-off:Steve");
    expect(off).toHaveLength(1);
    expect(off[0].severity).toBe("info");
    expect(off[0].message).toBe(
      "Steve has the PluginOS 0.5.0 extension installed but turned off; you can remove it in Settings > Extensions."
    );
    expect(off[0].fix?.kind).toBe("manual");
  });

  it("D2: missing settings file or absent field counts as enabled", async () => {
    await writeJson(join(appSupport, "Steve", "Claude Extensions Settings", `${EXT_ID}.json`), {
      userConfig: { apiKey: "sk-super-secret" },
    });
    const r = await collect("1.0.0");
    expect(r.desktopProfiles.map((p) => p.extensionEnabled)).toEqual([true, true]);
  });

  it("D2: never leaks other fields of the extension settings file", async () => {
    await disableExtension("Steve");
    const r = await collect("1.0.0");
    expect(JSON.stringify(r)).not.toContain("sk-super-secret");
    await runDoctor(["--json"], {
      home,
      appSupportDir: appSupport,
      psOutput: PS,
      currentVersion: "1.0.0",
      cwd,
      ...NET,
    });
    await runDoctor([], {
      home,
      appSupportDir: appSupport,
      psOutput: PS,
      currentVersion: "1.0.0",
      cwd,
      ...NET,
    });
    const out = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(out).not.toContain("sk-super-secret");
    expect(out).toContain("extension: 0.5.0 (turned off)");
    expect(out).toContain('"extensionEnabled": false');
  });

  it("D3: an unpinned plugin-cache spec is a warn with a manual /plugin fix", async () => {
    await writeJson(
      join(home, ".claude", "plugins", "cache", "pluginos", "pluginos", "0.8.1", ".mcp.json"),
      { mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos"] } } }
    );
    const r = await collect("1.0.0");
    const f = r.findings.filter((x) => x.id.startsWith("claude-code-unpinned:"));
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warn");
    expect(f[0].message).toContain(
      'runs "pluginos" as pluginos with no version; it starts whatever npm\'s latest PluginOS is (older than this 1.0.0), which runs its own pre-1.0 server.'
    );
    expect(f[0].fix).toEqual({
      kind: "manual",
      steps: ["In Claude Code, run /plugin and update the pluginos plugin."],
    });
  });

  it("only the installed plugin version counts; older cache copies are ignored", async () => {
    const cacheDir = join(home, ".claude", "plugins", "cache", "pluginos", "pluginos");
    await writeJson(join(cacheDir, "0.8.1", ".mcp.json"), {
      mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos"] } },
    });
    await writeJson(join(cacheDir, "1.0.0", ".mcp.json"), {
      mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos@1.0.0"] } },
    });
    await writeJson(join(home, ".claude", "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: {
        "pluginos@pluginos": [
          { scope: "user", version: "1.0.0", installPath: join(cacheDir, "1.0.0") },
        ],
      },
    });
    const r = await collect("1.0.0");
    expect(r.findings.filter((x) => x.id.startsWith("claude-code-"))).toHaveLength(0);
    expect(r.claudeCode.map((c) => c.spec)).toEqual(["pluginos@1.0.0"]);
  });

  it("D3: unpinned or @latest in an unmanaged file offers a pin rewrite; local paths are ignored", async () => {
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: {
        a: { command: "npx", args: ["pluginos@latest"] },
        b: { command: "node", args: ["/Users/x/repo/packages/mcp-server/bin/pluginos.js"] },
      },
    });
    const r = await collect("1.0.0");
    const f = r.findings.filter((x) => x.id.startsWith("claude-code-unpinned:"));
    expect(f).toHaveLength(1);
    expect(f[0].fix).toMatchObject({
      kind: "rewrite-pin",
      from: "pluginos@latest",
      to: "pluginos@1.0.0",
    });
  });

  it("channel pins: @next is an info finding with no fix; bare and @latest keep the warning", async () => {
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: { n: { command: "npx", args: ["-y", "pluginos@next"] } },
    });
    let r = await collect("1.0.0");
    const f = r.findings.filter(
      (x) => x.id.startsWith("claude-code-") && x.message.includes("@next")
    );
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("info");
    expect(f[0].fix).toBeUndefined();
    expect(f[0].message).toBe(
      `${join(cwd, ".mcp.json")} runs "n" as pluginos@next, the beta channel; it starts the newest beta each time.`
    );
    for (const spec of ["pluginos", "pluginos@latest"]) {
      await writeJson(join(cwd, ".mcp.json"), {
        mcpServers: { n: { command: "npx", args: ["-y", spec] } },
      });
      r = await collect("1.0.0");
      const u = r.findings.filter((x) => x.id.startsWith("claude-code-unpinned:"));
      expect(u).toHaveLength(1);
      expect(u[0].severity).toBe("warn");
    }
  });

  it("beta pins compare as semver: beta.1 is stale against beta.3, beta.3 is not", async () => {
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: { n: { command: "npx", args: ["-y", "pluginos@1.0.0-beta.1"] } },
    });
    let r = await collect("1.0.0-beta.3");
    expect(r.findings.filter((x) => x.id.startsWith("claude-code-pin:"))).toHaveLength(1);
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: { n: { command: "npx", args: ["-y", "pluginos@1.0.0-beta.3"] } },
    });
    r = await collect("1.0.0-beta.3");
    expect(r.findings.filter((x) => x.id.startsWith("claude-code-"))).toHaveLength(0);
    await writeJson(join(cwd, ".mcp.json"), {
      mcpServers: { n: { command: "npx", args: ["-y", "pluginos@1.0.0-beta.3"] } },
    });
    r = await collect("1.0.0");
    expect(r.findings.filter((x) => x.id.startsWith("claude-code-pin:"))).toHaveLength(1);
  });

  it("D3: an unpinned Desktop config spec is flagged the same way", async () => {
    await writeJson(join(appSupport, "Claude", "claude_desktop_config.json"), {
      mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos"] } },
    });
    const r = await collect("1.0.0");
    const f = r.findings.filter((x) => x.id.startsWith("desktop-unpinned:Claude"));
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("warn");
    expect(f[0].fix).toMatchObject({ kind: "rewrite-pin", from: "pluginos", to: "pluginos@1.0.0" });
  });

  it("D4: says no pre-1.0 PluginOS processes when none are left", async () => {
    await runDoctor([], {
      home,
      appSupportDir: appSupport,
      psOutput: "",
      currentVersion: "1.0.0",
      cwd,
      ...NET,
    });
    const out = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(out).toContain("no pre-1.0 PluginOS processes");
    expect(out).not.toContain("no PluginOS processes");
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

  async function siblings(file: string): Promise<string[]> {
    const name = basename(file);
    return (await readdir(dirname(file))).filter((n) => n !== name && n.startsWith(name));
  }

  it("rewrites the pin after a yes and keeps a timestamped backup", async () => {
    const { finding, file } = await pinFinding();
    const before = await readFile(file, "utf8");
    await writeFile(`${file}.bak`, "user's own backup");
    const results = await applyFixes([finding], async () => true, { home });
    expect(results).toEqual([{ id: finding.id, applied: true }]);
    const after = await readFile(file, "utf8");
    expect(after).toBe(before.replace('"pluginos@0.8.1"', '"pluginos@1.0.0"'));
    expect(after).toContain("secret"); // other servers untouched
    expect(await readFile(`${file}.bak`, "utf8")).toBe("user's own backup");
    const baks = (await siblings(file)).filter((n) => /\.pluginos-doctor-\d+\.bak$/.test(n));
    expect(baks).toHaveLength(1);
    expect(await readFile(join(dirname(file), baks[0]), "utf8")).toBe(before);
    expect((await siblings(file)).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  it("rewrites a symlinked config through the link, keeping the link", async () => {
    const realDir = join(home, "dotfiles");
    const real = join(realDir, "claude.json");
    const link = join(home, ".claude.json");
    const raw =
      '{\n  "mcpServers": {"p": {"command": "npx", "args": ["-y", "pluginos@0.8.1"]}}\n}\n';
    await mkdir(realDir, { recursive: true });
    await writeFile(real, raw);
    await symlink(real, link);
    const r = await collect("1.0.0");
    const finding = r.findings.find((f) => f.fix?.kind === "rewrite-pin" && f.fix.file === link);
    expect(finding).toBeDefined();

    const [res] = await applyFixes([finding!], async () => true, { home });
    expect(res.applied).toBe(true);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(real);
    expect(await readFile(real, "utf8")).toBe(raw.replace("pluginos@0.8.1", "pluginos@1.0.0"));
    const baks = (await readdir(realDir)).filter((n) => n.endsWith(".bak"));
    expect(baks).toHaveLength(1);
    expect(await readFile(join(realDir, baks[0]), "utf8")).toBe(raw);
    expect((await readdir(realDir)).some((n) => n.includes(".tmp-"))).toBe(false);
    expect((await readdir(home)).some((n) => n.includes(".tmp-") || n.endsWith(".bak"))).toBe(
      false
    );
  });

  it("leaves the file alone after a no", async () => {
    const { finding, file } = await pinFinding();
    const before = await readFile(file, "utf8");
    const results = await applyFixes([finding], async () => false, { home });
    expect(results).toEqual([{ id: finding.id, applied: false }]);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await siblings(file)).toEqual([]);
  });

  it("refuses when the pin no longer matches the scan", async () => {
    const { finding, file } = await pinFinding();
    const edited = (await readFile(file, "utf8")).replace("pluginos@0.8.1", "pluginos@0.9.0");
    await writeFile(file, edited);
    const [res] = await applyFixes([finding], async () => true, { home });
    expect(res.applied).toBe(false);
    expect(res.error).toMatch(/changed since the scan/);
    expect(await readFile(file, "utf8")).toBe(edited);
  });

  it("aborts when the file changes between read and rename, leaving no temp file", async () => {
    const { finding, file } = await pinFinding();
    const concurrent = (await readFile(file, "utf8")) + " ";
    const [res] = await applyFixes([finding], async () => true, {
      home,
      beforeCommit: async (f) => writeFile(f, concurrent),
    });
    expect(res.applied).toBe(false);
    expect(res.error).toMatch(/changed since the scan/);
    expect(await readFile(file, "utf8")).toBe(concurrent);
    expect((await siblings(file)).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  it("leaves the original intact and no partial file when the write fails", async () => {
    const { finding, file } = await pinFinding();
    const before = await readFile(file, "utf8");
    const [res] = await applyFixes([finding], async () => true, {
      home,
      beforeCommit: async () => {
        throw Object.assign(new Error("disk full: " + before), { code: "ENOSPC" });
      },
    });
    expect(res).toEqual({ id: finding.id, applied: false, error: "failed (ENOSPC)" });
    expect(await readFile(file, "utf8")).toBe(before);
    expect((await siblings(file)).some((n) => n.includes(".tmp-"))).toBe(false);
  });

  it("changes only the pin at jsonPath when the same spec occurs several times", async () => {
    const file = join(home, ".claude.json");
    const raw =
      '{\n  "numStartups": 3,\n  "projects": {\n    "/a": {"mcpServers": {"p": {"command": "npx", "args": ["pluginos@0.8.1"]}}},\n' +
      '    "/b":   { "mcpServers" : { "p" : { "args" : [ "-y",  "pluginos@0.8.1" ] , "env": {"K": "secret"} } } }\n  }\n}\n';
    await writeFile(file, raw);
    const r = await collect("1.0.0");
    const finding = r.findings.find(
      (f) => f.fix?.kind === "rewrite-pin" && f.fix.jsonPath.includes("/b")
    );
    expect(finding).toBeDefined();
    const [res] = await applyFixes([finding!], async () => true, { home });
    expect(res.applied).toBe(true);
    const after = await readFile(file, "utf8");
    const i = raw.lastIndexOf('"pluginos@0.8.1"');
    expect(after).toBe(raw.slice(0, i) + '"pluginos@1.0.0"' + raw.slice(i + 16));
  });

  it("writes one backup per file per run", async () => {
    const r = await collect("1.0.0");
    const file = join(appSupport, "Steve", "claude_desktop_config.json");
    const before = await readFile(file, "utf8");
    const pin = r.findings.find((f) => f.fix?.kind === "rewrite-pin" && f.fix.file === file)!;
    const fix = pin.fix as Extract<FixAction, { kind: "rewrite-pin" }>;
    // Second pin finding on the same file, as if a second server entry existed.
    const second: Finding = {
      ...pin,
      id: "again",
      fix: { ...fix, from: "pluginos@1.0.0", to: "pluginos@1.0.1" },
    };
    const results = await applyFixes([pin, second], async () => true, { home });
    expect(results.map((x) => x.applied)).toEqual([true, true]);
    const baks = (await siblings(file)).filter((n) => n.endsWith(".bak"));
    expect(baks).toHaveLength(1);
    expect(await readFile(join(dirname(file), baks[0]), "utf8")).toBe(before);
  });

  it("reports invalid JSON without quoting the file", async () => {
    const { finding, file } = await pinFinding();
    await writeFile(file, '{"mcpServers": {"x": {"env": {"API_KEY": "secret"}} oops');
    const [res] = await applyFixes([finding], async () => true, { home });
    expect(res.applied).toBe(false);
    expect(res.error).toBe(`${file} is not valid JSON right now; run doctor again`);
    expect(res.error).not.toContain("secret");
  });

  it("sends SIGTERM only to a pre-1.0 process", async () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const findings: Finding[] = [
      {
        id: "a",
        severity: "warn",
        message: "old",
        fix: { kind: "stop-process", pids: [21], app: "Steve" },
      },
      {
        id: "b",
        severity: "warn",
        message: "new",
        fix: { kind: "stop-process", pids: [30], app: "unknown" },
      },
    ];
    const results = await applyFixes(findings, async () => true, { home, psOutput: PS });
    expect(kill).toHaveBeenCalledTimes(1);
    expect(kill).toHaveBeenCalledWith(21, "SIGTERM");
    expect(results[0].applied).toBe(true);
    expect(results[1].applied).toBe(false);
  });

  it("removes the legacy lock but refuses v1/ and look-alike dirs", async () => {
    const lock = join(home, ".pluginos", "server.pid.lock");
    const v1 = join(home, ".pluginos", "v1", "state.json");
    await writeFile(v1, "{}");
    const elsewhere = join(cwd, ".pluginos", "server.pid");
    await mkdir(dirname(elsewhere), { recursive: true });
    await writeFile(elsewhere, "1");
    const results = await applyFixes(
      [
        { id: "lock", severity: "warn", message: "lock", fix: { kind: "remove-file", path: lock } },
        { id: "v1", severity: "warn", message: "v1", fix: { kind: "remove-file", path: v1 } },
        { id: "x", severity: "warn", message: "x", fix: { kind: "remove-file", path: elsewhere } },
      ],
      async () => true,
      { home }
    );
    expect(results.map((x) => x.applied)).toEqual([true, false, false]);
    expect(await exists(lock)).toBe(false);
    expect(await exists(v1)).toBe(true);
    expect(await exists(elsewhere)).toBe(true);
  });

  it("removes an npx copy but refuses other dirs and copies in use", async () => {
    const copy = join(home, ".npm", "_npx", "abc123");
    const inUse = join(home, ".npm", "_npx", "busy");
    await writeJson(join(inUse, "node_modules", "pluginos", "package.json"), { version: "0.5.0" });
    const notPluginos = join(home, ".npm", "_npx", "other");
    await mkdir(join(notPluginos, "node_modules", "left-pad"), { recursive: true });
    const outside = join(cwd, "_npx", "abc");
    await writeJson(join(outside, "node_modules", "pluginos", "package.json"), {
      version: "0.5.0",
    });
    const ps = `  PID  PPID COMMAND\n   40     1 node ${inUse}/node_modules/.bin/pluginos\n`;
    const dirFix = (id: string, path: string): Finding => ({
      id,
      severity: "info",
      message: id,
      fix: { kind: "remove-dir", path },
    });
    const results = await applyFixes(
      [
        dirFix("copy", copy),
        dirFix("busy", inUse),
        dirFix("other", notPluginos),
        dirFix("out", outside),
      ],
      async () => true,
      { home, psOutput: ps }
    );
    expect(results.map((x) => x.applied)).toEqual([true, false, false, false]);
    expect(await exists(copy)).toBe(false);
    for (const d of [inUse, notPluginos, outside]) expect(await exists(d)).toBe(true);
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

  it("--json leaves out process command lines", async () => {
    await runDoctor(["--json"], deps());
    const report = JSON.parse(log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n"));
    expect(report.diagnosis.processes.length).toBeGreaterThan(0);
    for (const p of report.diagnosis.processes) {
      expect(Object.keys(p).sort()).toEqual(["parentApp", "pid", "version"]);
    }
  });

  it("--fix refuses to run without a terminal", async () => {
    const code = await runDoctor(["--fix"], { ...deps(), isTTY: false });
    expect(code).toBe(2);
    const out = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(out).toContain("Run it in a terminal");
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

describe("Cowork plugin copies", () => {
  const rpm = (app: string): string =>
    join(appSupport, app, "local-agent-mode-sessions", "a", "b", "rpm", "plugin_x");

  async function cowork(app: string, name: string, version: string, args?: string[]) {
    const dir = rpm(app);
    await writeJson(join(dir, ".claude-plugin", "plugin.json"), { name, version });
    if (args) await writeJson(join(dir, ".mcp.json"), { mcpServers: { pluginos: { args } } });
  }

  it("warns on an unpinned copy and lists it", async () => {
    await cowork("Claude", "pluginos", "0.8.0", ["-y", "pluginos"]);
    const r = await collect("0.8.0");
    expect(r.coworkPlugins).toHaveLength(1);
    expect(r.coworkPlugins[0]).toMatchObject({ app: "Claude", version: "0.8.0", spec: "pluginos" });
    const f = r.findings.find((x) => x.id === "cowork-plugin:Claude:0.8.0:pluginos");
    expect(f?.severity).toBe("warn");
    expect(f?.fix).toEqual({
      kind: "manual",
      steps: [
        "In Claude, open Customize > Plugins and remove the uploaded PluginOS plugin.",
        "Install PluginOS from the plugin directory instead, then run: npx pluginos doctor",
      ],
    });
  });

  it("reports the same copy held by two sessions once", async () => {
    await cowork("Claude", "pluginos", "0.8.0", ["-y", "pluginos"]);
    const other = join(
      appSupport,
      "Claude",
      "local-agent-mode-sessions",
      "c",
      "d",
      "rpm",
      "plugin_y"
    );
    await writeJson(join(other, ".claude-plugin", "plugin.json"), {
      name: "pluginos",
      version: "0.8.0",
    });
    await writeJson(join(other, ".mcp.json"), {
      mcpServers: { pluginos: { args: ["-y", "pluginos"] } },
    });
    const r = await collect("0.8.0");
    expect(r.coworkPlugins).toHaveLength(1);
    expect(r.findings.filter((x) => x.id.startsWith("cowork-plugin:"))).toHaveLength(1);
    expect(r.findings.find((x) => x.id.startsWith("cowork-plugin:"))?.id).toBe(
      "cowork-plugin:Claude:0.8.0:pluginos"
    );
  });

  it("raises no finding for a pinned, current copy", async () => {
    await cowork("Claude", "pluginos", "0.8.0", ["-y", "pluginos@0.8.0"]);
    const r = await collect("0.8.0");
    expect(r.coworkPlugins).toHaveLength(1);
    expect(r.findings.some((x) => x.id.startsWith("cowork-plugin:"))).toBe(false);
  });

  it("uses staleness severity for an old pinned copy", async () => {
    await cowork("Claude", "pluginos", "0.8.0", ["-y", "pluginos@0.8.0"]);
    const r = await collect("1.0.0");
    expect(r.findings.find((x) => x.id.startsWith("cowork-plugin:Claude:0.8.0:"))?.severity).toBe(
      "error"
    );
  });

  it("ignores other plugins", async () => {
    await cowork("Claude", "other", "1.0.0", ["-y", "pluginos"]);
    const r = await collect("0.8.0");
    expect(r.coworkPlugins).toEqual([]);
    expect(r.findings.some((x) => x.id.startsWith("cowork-plugin:"))).toBe(false);
  });

  it("does not throw on missing, invalid or incomplete data", async () => {
    let r = await collect("0.8.0");
    expect(r.coworkPlugins).toEqual([]);
    await mkdir(join(rpm("Claude"), ".claude-plugin"), { recursive: true });
    await writeFile(join(rpm("Claude"), ".claude-plugin", "plugin.json"), "{not json");
    r = await collect("0.8.0");
    expect(r.coworkPlugins).toEqual([]);
    await cowork("Claude", "pluginos", "0.8.0");
    r = await collect("0.8.0");
    expect(r.findings.some((x) => x.id.startsWith("cowork-plugin:"))).toBe(false);
  });
});
