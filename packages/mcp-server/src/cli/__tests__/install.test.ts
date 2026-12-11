import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installBridge,
  installSuccessLines,
  npmInstallHint,
  runInstall,
  type InstallOptions,
} from "../install.js";

const FIXTURE_FILES = {
  "manifest.json": '{"name":"PluginOS Bridge","version":"0.4.4"}',
  "code.js": "// stub code",
  "ui.html": "<html></html>",
  "bootloader.html": "<html></html>",
};

async function setupSourceDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pluginos-source-"));
  for (const [name, contents] of Object.entries(FIXTURE_FILES)) {
    await writeFile(join(dir, name), contents);
  }
  return dir;
}

describe("installBridge", () => {
  let targetDir: string;
  let sourceDir: string;
  let log: ReturnType<typeof vi.spyOn>;
  let err: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    targetDir = await mkdtemp(join(tmpdir(), "pluginos-target-"));
    sourceDir = await setupSourceDir();
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    err = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    log.mockRestore();
    err.mockRestore();
    await rm(targetDir, { recursive: true, force: true });
    await rm(sourceDir, { recursive: true, force: true });
  });

  it("copies all 4 bridge files to the target dir", async () => {
    const opts: InstallOptions = { sourceDir, targetDir };
    const result = await installBridge(opts);
    expect(result.ok).toBe(true);
    // Version is read from mcp-server's package.json (single source of truth),
    // not the bridge manifest — Figma manifests don't carry a version field.
    expect(typeof result.version).toBe("string");
    expect(result.version).toMatch(/^\d+\.\d+\.\d+/);
    for (const name of Object.keys(FIXTURE_FILES)) {
      const content = await readFile(join(targetDir, name), "utf-8");
      expect(content).toBe(FIXTURE_FILES[name as keyof typeof FIXTURE_FILES]);
    }
  });

  it("is idempotent: re-running with new contents overwrites", async () => {
    await installBridge({ sourceDir, targetDir });
    await writeFile(
      join(sourceDir, "manifest.json"),
      '{"name":"PluginOS Bridge","version":"0.4.5"}'
    );
    const result = await installBridge({ sourceDir, targetDir });
    expect(result.ok).toBe(true);
    expect(typeof result.version).toBe("string");
    const manifest = await readFile(join(targetDir, "manifest.json"), "utf-8");
    expect(manifest).toContain("0.4.5");
  });

  it("creates the target dir if missing", async () => {
    const nestedTarget = join(targetDir, "nested", "bridge");
    const result = await installBridge({ sourceDir, targetDir: nestedTarget });
    expect(result.ok).toBe(true);
    const manifest = await readFile(join(nestedTarget, "manifest.json"), "utf-8");
    expect(manifest).toContain("0.4.4");
  });

  it("fails when sourceDir is missing files", async () => {
    const brokenSource = await mkdtemp(join(tmpdir(), "pluginos-broken-"));
    try {
      await writeFile(join(brokenSource, "manifest.json"), "{}");
      const result = await installBridge({ sourceDir: brokenSource, targetDir });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/missing/i);
    } finally {
      await rm(brokenSource, { recursive: true, force: true });
    }
  });

  it("reports the correct version on success", async () => {
    const result = await installBridge({ sourceDir, targetDir });
    expect(typeof result.version).toBe("string");
    expect(result.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("uses 'updated' verb on second run (idempotency reflected in output)", async () => {
    const first = await installBridge({ sourceDir, targetDir });
    expect(first.action).toBe("installed");
    const second = await installBridge({ sourceDir, targetDir });
    expect(second.action).toBe("updated");
  });

  it("produces a manifest whose main/ui paths resolve to files that exist", async () => {
    // Regression test for the Figma-import failure: if bundle-bridge.cjs ships
    // a manifest with `main: "dist/code.js"` into a flat layout, the import
    // breaks. Whichever layer rewrites the paths must keep them in sync with
    // the files that actually land next to the manifest.
    const realisticManifest = JSON.stringify({
      name: "PluginOS Bridge",
      id: "test",
      api: "1.0.0",
      editorType: ["figma"],
      main: "code.js",
      ui: "bootloader.html",
    });
    await writeFile(join(sourceDir, "manifest.json"), realisticManifest);
    const result = await installBridge({ sourceDir, targetDir });
    expect(result.ok).toBe(true);
    const parsed = JSON.parse(await readFile(join(targetDir, "manifest.json"), "utf-8"));
    expect(parsed.main).not.toMatch(/^dist\//);
    expect(parsed.ui).not.toMatch(/^dist\//);
    // Both referenced files must exist next to the manifest.
    await expect(access(join(targetDir, parsed.main))).resolves.toBeUndefined();
    await expect(access(join(targetDir, parsed.ui))).resolves.toBeUndefined();
  });
});

describe("runInstall --with-agent", () => {
  let log: ReturnType<typeof vi.spyOn>;
  let err: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    err = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    err.mockRestore();
  });

  it("rejects unknown --with-agent value", async () => {
    const code = await runInstall(["--with-agent", "nonsense"], { skipBridge: true });
    expect(code).toBe(1);
    const errOutput = err.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(errOutput).toMatch(/unknown agent/i);
    expect(errOutput).toContain("cursor");
    expect(errOutput).toContain("generic");
  });

  it("accepts --with-agent generic and prints the snippet", async () => {
    const code = await runInstall(["--with-agent", "generic"], { skipBridge: true });
    expect(code).toBe(0);
    const logOutput = log.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(logOutput).toContain("mcpServers");
  });
});

describe("npm install hint", () => {
  const savedOverride = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  afterEach(() => {
    if (savedOverride === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = savedOverride;
  });

  it("pins the global install command to the running package version and never @latest", () => {
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = "9.8.7";
    const hint = npmInstallHint();
    expect(hint).toBe("npm install -g pluginos@9.8.7");
    expect(hint).not.toContain("@latest");
  });
});

describe("install output per platform", () => {
  it("darwin: absolute path, ⌘⇧G tip, already-imported note", () => {
    const text = installSuccessLines(
      { action: "installed", version: "1.0.0" },
      "darwin",
      "/Users/dimi"
    ).join("\n");
    expect(text).toContain("/Users/dimi/.pluginos/bridge/manifest.json");
    expect(text).toContain("press ⌘⇧G and paste the path");
    expect(text).toContain("Already imported PluginOS Bridge from this folder? Just run it again.");
  });

  it("win32: backslash path, no Finder tip", () => {
    const text = installSuccessLines(
      { action: "updated", version: "1.0.0" },
      "win32",
      "C:\\Users\\Dimi"
    ).join("\n");
    expect(text).toContain("C:\\Users\\Dimi\\.pluginos\\bridge\\manifest.json");
    expect(text).not.toContain("⌘⇧G");
    expect(text).toContain("✓ updated to v1.0.0");
  });
});
