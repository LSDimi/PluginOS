import { describe, it, expect, beforeAll } from "vitest";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..", "..");
const outFile = join(pkgRoot, "dist", "pluginos.mcpb");
const dxtFile = join(pkgRoot, "dist", "pluginos.dxt");

describe("build:dxt", () => {
  beforeAll(() => {
    execSync("node scripts/build-dxt.mjs", { cwd: pkgRoot, stdio: "inherit" });
  });

  it("produces a pluginos.mcpb file", () => {
    expect(existsSync(outFile)).toBe(true);
  });

  it("includes manifest.json with the package version", () => {
    const zip = new AdmZip(outFile);
    const entry = zip.getEntry("manifest.json");
    expect(entry).not.toBeNull();
    const manifest = JSON.parse(entry!.getData().toString("utf8"));
    const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
    expect(manifest.version).toBe(pkg.version);
  });

  it("runs its own bundled server with Claude's Node (no npx, no Node install)", () => {
    const zip = new AdmZip(outFile);
    const manifest = JSON.parse(zip.getEntry("manifest.json")!.getData().toString("utf8"));
    expect(manifest.server.type).toBe("node");
    expect(manifest.server.entry_point).toBe("server/index.js");
    expect(manifest.server.mcp_config.command).toBe("node");
    expect(manifest.server.mcp_config.args).toEqual(["${__dirname}/server/index.js"]);
    expect(manifest.server.mcp_config.env.PLUGINOS_INSTALL_SOURCE).toBe("mcpb");
    expect(JSON.stringify(manifest)).not.toContain("npx");
  });

  it("carries the bundled server, its UI and the Figma plugin files", () => {
    const names = new AdmZip(outFile).getEntries().map((e) => e.entryName);
    for (const f of [
      "server/index.js",
      "server/ui.html",
      "server/bridge/manifest.json",
      "server/bridge/code.js",
      "server/bridge/ui.html",
      "server/bridge/bootloader.html",
    ]) {
      expect(names).toContain(f);
    }
  });

  it("bundles every npm dependency (nothing left to install)", () => {
    const zip = new AdmZip(outFile);
    const server = zip.getEntry("server/index.js")!.getData().toString("utf8");
    expect(server).not.toMatch(
      /^import [^\n]* from ["'](ws|zod|@modelcontextprotocol\/sdk[^"']*)["'];?$/m
    );
  });

  it("keeps pluginos.dxt byte-identical to pluginos.mcpb", () => {
    expect(existsSync(dxtFile)).toBe(true);
    expect(readFileSync(dxtFile).equals(readFileSync(outFile))).toBe(true);
  });
});
