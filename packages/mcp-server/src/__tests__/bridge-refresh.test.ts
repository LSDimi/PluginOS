import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  refreshBridgeIfOlder,
  installedBridgeVersion,
  BRIDGE_VERSION_FILE,
} from "../bridge-refresh.js";
import { installBridge } from "../cli/install.js";
import { olderThan } from "../semver.js";

const FILES = {
  "manifest.json": '{"name":"PluginOS Bridge"}',
  "code.js": "// new code",
  "ui.html": "<html>new</html>",
  "bootloader.html": "<html>boot</html>",
};

describe("olderThan (semver precedence)", () => {
  it("orders prereleases below their release and by numeric id", () => {
    expect(olderThan("1.0.0-beta.6", "1.0.0-beta.7")).toBe(true);
    expect(olderThan("1.0.0-beta.7", "1.0.0")).toBe(true);
    expect(olderThan("1.0.0-beta.9", "1.0.0-beta.10")).toBe(true);
    expect(olderThan("1.0.0", "1.0.0-beta.7")).toBe(false);
    expect(olderThan("1.0.0-beta.7", "1.0.0-beta.7")).toBe(false);
    expect(olderThan("0.9.9", "1.0.0-beta.1")).toBe(true);
  });
});

describe("refreshBridgeIfOlder", () => {
  let root: string;
  let sourceDir: string;
  let targetDir: string;
  const lines: string[] = [];
  const log = (l: string): void => {
    lines.push(l);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pluginos-refresh-"));
    sourceDir = join(root, "src");
    targetDir = join(root, "home", ".pluginos", "bridge");
    await mkdir(sourceDir, { recursive: true });
    for (const [n, c] of Object.entries(FILES)) await writeFile(join(sourceDir, n), c);
    lines.length = 0;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function seedInstalled(version: string | null, ui = "<html>old</html>"): Promise<void> {
    await mkdir(targetDir, { recursive: true });
    await writeFile(join(targetDir, "manifest.json"), '{"name":"PluginOS Bridge"}');
    await writeFile(join(targetDir, "code.js"), "// old code");
    await writeFile(join(targetDir, "ui.html"), ui);
    await writeFile(join(targetDir, "bootloader.html"), "<html>boot</html>");
    if (version !== null) {
      await writeFile(join(targetDir, BRIDGE_VERSION_FILE), JSON.stringify({ version }));
    }
  }

  it("does not create the bridge folder when it was never installed", async () => {
    const r = await refreshBridgeIfOlder({
      targetDir,
      sourceDir,
      runningVersion: "1.0.0",
      log,
    });
    expect(r.action).toBe("absent");
    expect(existsSync(join(root, "home", ".pluginos"))).toBe(false);
    expect(lines).toEqual([]);
  });

  it("refreshes older files and records the new version", async () => {
    await seedInstalled("1.0.0-beta.6");
    const r = await refreshBridgeIfOlder({
      targetDir,
      sourceDir,
      runningVersion: "1.0.0-beta.7",
      log,
    });
    expect(r.action).toBe("refreshed");
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// new code");
    expect(await installedBridgeVersion(targetDir)).toBe("1.0.0-beta.7");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("1.0.0-beta.6");
    expect(lines[0]).toContain("1.0.0-beta.7");
  });

  it("refreshes a prerelease to its stable release", async () => {
    await seedInstalled("1.0.0-beta.7");
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("refreshed");
  });

  it("never downgrades newer files", async () => {
    await seedInstalled("1.1.0");
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("newer");
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// old code");
    expect(await installedBridgeVersion(targetDir)).toBe("1.1.0");
  });

  it("never downgrades a stable release to its prerelease", async () => {
    await seedInstalled("1.0.0");
    const r = await refreshBridgeIfOlder({
      targetDir,
      sourceDir,
      runningVersion: "1.0.0-beta.7",
      log,
    });
    expect(r.action).toBe("newer");
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// old code");
  });

  it("leaves the same version alone", async () => {
    await seedInstalled("1.0.0");
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("current");
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// old code");
    expect(lines).toEqual([]);
  });

  it("reads the version from ui.html when there is no version file (older installs)", async () => {
    await seedInstalled(null, "<html>npx pluginos@1.0.0-beta.4</html>");
    expect(await installedBridgeVersion(targetDir)).toBe("1.0.0-beta.4");
    const r = await refreshBridgeIfOlder({
      targetDir,
      sourceDir,
      runningVersion: "1.0.0-beta.6",
      log,
    });
    expect(r.action).toBe("refreshed");
  });

  it("leaves a newer ui.html-only install alone", async () => {
    await seedInstalled(null, "<html>pluginos@2.0.0</html>");
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("newer");
  });

  it("trusts the files over a stale version file (an older install downgraded them)", async () => {
    await seedInstalled("1.0.0", "<html>npx -y pluginos@1.0.0-beta.6 install</html>");
    expect(await installedBridgeVersion(targetDir)).toBe("1.0.0-beta.6");
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("refreshed");
  });

  it("uses the lower version when the version file is the older one", async () => {
    await seedInstalled("1.0.0-beta.5", "<html>pluginos@1.0.0</html>");
    expect(await installedBridgeVersion(targetDir)).toBe("1.0.0-beta.5");
  });

  it("refreshes when the installed version cannot be read at all", async () => {
    await seedInstalled(null);
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("refreshed");
  });

  it("reports a failure in one line and never throws", async () => {
    await seedInstalled("0.9.0");
    await rm(join(sourceDir, "code.js"));
    const r = await refreshBridgeIfOlder({ targetDir, sourceDir, runningVersion: "1.0.0", log });
    expect(r.action).toBe("failed");
    expect(lines).toHaveLength(1);
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// old code");
  });

  it("survives an installer that throws", async () => {
    await seedInstalled("0.9.0");
    const r = await refreshBridgeIfOlder({
      targetDir,
      sourceDir,
      runningVersion: "1.0.0",
      log,
      install: () => Promise.reject(new Error("boom")),
    });
    expect(r.action).toBe("failed");
    expect(lines[0]).toContain("boom");
  });
});

describe("installBridge version file", () => {
  let root: string;
  const saved = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "pluginos-verfile-"));
    await mkdir(join(root, "src"));
    for (const [n, c] of Object.entries(FILES)) await writeFile(join(root, "src", n), c);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = saved;
  });

  it("records the running package version next to the bridge files", async () => {
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = "9.8.7";
    const targetDir = join(root, "bridge");
    const r = await installBridge({ sourceDir: join(root, "src"), targetDir });
    expect(r.ok).toBe(true);
    const parsed = JSON.parse(await readFile(join(targetDir, BRIDGE_VERSION_FILE), "utf-8"));
    expect(parsed.version).toBe("9.8.7");
  });

  it("writes manifest.json last and leaves no temp files when a copy fails", async () => {
    const src = join(root, "src");
    await rm(join(src, "ui.html"));
    await mkdir(join(src, "ui.html")); // exists, but reading it fails (EISDIR)
    const targetDir = join(root, "bridge");
    const r = await installBridge({ sourceDir: src, targetDir });
    expect(r.ok).toBe(false);
    const left = await readdir(targetDir);
    expect(left).not.toContain("manifest.json");
    expect(left.filter((n) => n.includes(".tmp"))).toEqual([]);
  });

  it("survives concurrent installs into the same folder", async () => {
    const targetDir = join(root, "bridge");
    const results = await Promise.all(
      Array.from({ length: 6 }, () => installBridge({ sourceDir: join(root, "src"), targetDir }))
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await readFile(join(targetDir, "code.js"), "utf-8")).toBe("// new code");
    expect((await readdir(targetDir)).filter((n) => n.includes(".tmp"))).toEqual([]);
  });

  it("does not write the daemon log to stdout", async () => {
    const out = vi.spyOn(process.stdout, "write");
    const targetDir = join(root, "bridge");
    await mkdir(targetDir, { recursive: true });
    await writeFile(join(targetDir, "manifest.json"), "{}");
    await refreshBridgeIfOlder({
      targetDir,
      sourceDir: join(root, "src"),
      runningVersion: "1.0.0",
    });
    expect(out).not.toHaveBeenCalled();
    out.mockRestore();
  });
});
