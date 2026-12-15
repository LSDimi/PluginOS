import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
// @ts-expect-error -- plain .mjs build script, no type declarations
import { buildDesktopBundle, guideText } from "../../scripts/package-desktop-bundle.mjs";

describe("Claude Desktop bundle zip", () => {
  let dir: string;
  let inputs: {
    mcpbPath: string;
    manifestPath: string;
    bridgeDistDir: string;
    version: string;
    outFile: string;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pos-bundle-"));
    const dist = join(dir, "dist");
    mkdirSync(dist);
    for (const f of ["code.js", "bootloader.html", "ui.html"]) writeFileSync(join(dist, f), f);
    writeFileSync(join(dir, "pluginos.mcpb"), "mcpb-bytes");
    writeFileSync(join(dir, "manifest.json"), '{"name":"PluginOS Bridge"}');
    inputs = {
      mcpbPath: join(dir, "pluginos.mcpb"),
      manifestPath: join(dir, "manifest.json"),
      bridgeDistDir: dist,
      version: "1.0.0",
      outFile: join(dir, "out", "pluginos-claude-desktop.zip"),
    };
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("puts the installer, the Figma plugin and the guide under one folder", () => {
    buildDesktopBundle(inputs);
    const names = new AdmZip(inputs.outFile)
      .getEntries()
      .map((e) => e.entryName)
      .sort();
    expect(names).toEqual([
      "PluginOS/PluginOS for Figma/dist/bootloader.html",
      "PluginOS/PluginOS for Figma/dist/code.js",
      "PluginOS/PluginOS for Figma/dist/ui.html",
      "PluginOS/PluginOS for Figma/manifest.json",
      "PluginOS/Start here.txt",
      "PluginOS/pluginos.mcpb",
    ]);
    const zip = new AdmZip(inputs.outFile);
    expect(zip.readAsText("PluginOS/pluginos.mcpb")).toBe("mcpb-bytes");
    expect(zip.readAsText("PluginOS/PluginOS for Figma/manifest.json")).toContain(
      "PluginOS Bridge"
    );
  });

  it("refuses to build when an input is missing", () => {
    rmSync(inputs.mcpbPath);
    expect(() => buildDesktopBundle(inputs)).toThrow(/pluginos\.mcpb/);
  });

  it("guide names the version, the import path and how to update", () => {
    const text = guideText("1.0.0");
    expect(text).toContain("PluginOS 1.0.0 for Claude Desktop");
    expect(text).toContain("Import from manifest...");
    expect(text).toContain('"PluginOS for Figma"');
    expect(text).toContain("Always allow");
    expect(text).toContain("replace your old PluginOS folder");
    expect(text).not.toMatch(/[—–]/);
  });
});
