#!/usr/bin/env node
/**
 * One download for Claude Desktop users who don't use a terminal: the
 * one-file installer and the Figma plugin, side by side, with a short guide.
 * Output: packages/bridge-plugin/dist/pluginos-claude-desktop.zip (no version
 * in the name, so releases/latest/download/... always works).
 *
 * Contents, all under one top-level folder:
 *   PluginOS/pluginos.mcpb
 *   PluginOS/PluginOS for Figma/manifest.json
 *   PluginOS/PluginOS for Figma/dist/{code.js,bootloader.html,ui.html}
 *   PluginOS/Start here.txt
 *
 * Run after `build` (bridge-plugin) and `build:dxt` (mcp-server).
 */
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import AdmZip from "adm-zip";

export const BUNDLE_NAME = "pluginos-claude-desktop.zip";
export const ROOT = "PluginOS";
export const PLUGIN_FOLDER = "PluginOS for Figma";
export const GUIDE_NAME = "Start here.txt";
const DIST_FILES = ["code.js", "bootloader.html", "ui.html"];

export function guideText(version) {
  return `PluginOS ${version} for Claude Desktop

In this folder:
  pluginos.mcpb        adds PluginOS to Claude Desktop
  PluginOS for Figma   the Figma plugin

First, move this PluginOS folder somewhere you keep things, such as
Documents. Figma runs the plugin from it, so don't delete it later.

1. Add PluginOS to Claude
   Double-click pluginos.mcpb. Claude Desktop opens and asks to install
   PluginOS: click Install.

2. Add the plugin to Figma (only once)
   In the Figma desktop app, open a file. In the toolbar at the bottom,
   click Actions, open the Plugins & widgets tab and choose
   Import from manifest... . Drag manifest.json from the
   "PluginOS for Figma" folder into that window and click Open.
   (From the menu bar: Plugins > Development > Import plugin from manifest...)

3. Run it
   Actions > Plugins & widgets: search for PluginOS Bridge and click it.
   Wait until the panel says Connected.

4. Ask Claude
   Ask Claude Desktop about your Figma file, for example
   "What's on this page?". When Claude asks to use PluginOS,
   choose Always allow.

Updating later
   Download the newest pluginos-claude-desktop.zip from
   https://github.com/LSDimi/pluginos/releases/latest
   Double-click its pluginos.mcpb, then replace your old PluginOS folder with
   the new one in the same place. Figma picks it up the next time you run
   the plugin.

Help: https://github.com/LSDimi/pluginos/blob/main/INSTALL.md#claude-desktop
`;
}

/**
 * Write the bundle. Throws (naming the missing file) when an input is
 * missing, so a release never ships a half-empty zip.
 */
export function buildDesktopBundle({ mcpbPath, manifestPath, bridgeDistDir, version, outFile }) {
  const inputs = [mcpbPath, manifestPath, ...DIST_FILES.map((f) => join(bridgeDistDir, f))];
  for (const p of inputs) {
    if (!existsSync(p)) throw new Error(`[package-desktop-bundle] missing ${p}`);
  }
  const zip = new AdmZip();
  zip.addLocalFile(mcpbPath, ROOT, "pluginos.mcpb");
  zip.addFile(`${ROOT}/${PLUGIN_FOLDER}/manifest.json`, readFileSync(manifestPath));
  for (const f of DIST_FILES) {
    zip.addLocalFile(join(bridgeDistDir, f), `${ROOT}/${PLUGIN_FOLDER}/dist`);
  }
  zip.addFile(`${ROOT}/${GUIDE_NAME}`, Buffer.from(guideText(version), "utf8"));
  mkdirSync(dirname(outFile), { recursive: true });
  zip.writeZip(outFile);
  return outFile;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const version = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")).version;
  try {
    const out = buildDesktopBundle({
      mcpbPath: join(pkgRoot, "..", "mcp-server", "dist", "pluginos.mcpb"),
      manifestPath: join(pkgRoot, "manifest.json"),
      bridgeDistDir: join(pkgRoot, "dist"),
      version,
      outFile: join(pkgRoot, "dist", BUNDLE_NAME),
    });
    console.log(`[package-desktop-bundle] wrote ${out}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
