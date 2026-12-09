#!/usr/bin/env node
/**
 * Postversion hook for packages/mcp-server. When `npm version` bumps the
 * MCP server, propagate the same version string to every file that pins the
 * pluginos version: peer package.json manifests and the DXT manifest (both
 * the top-level `version` and its `server.mcp_config.args` pin) and the Claude
 * Code plugin `.mcp.json` pin, the Cursor plugin manifest/MCP pin and the README
 * "Add to Cursor" deeplink and the Figma plugin install blocks in README/INSTALL.
 *
 * Note: the Figma plugin UI (`bridge-plugin/src/ui-entry.ts` and
 * `bootloader.html`) reads `mcp-server/package.json#version` at webpack
 * build time, so no source-file rewrite is needed there.
 */
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");
const newVersion = require(path.join(repoRoot, "packages/mcp-server/package.json")).version;

// Peer manifests: set top-level version field.
const packageTargets = [
  "packages/claude-plugin/package.json",
  "packages/claude-plugin/.claude-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  "packages/shared/package.json",
  "packages/bridge-plugin/package.json",
];

for (const rel of packageTargets) {
  const abs = path.join(repoRoot, rel);
  const j = JSON.parse(fs.readFileSync(abs, "utf8"));
  j.version = newVersion;
  fs.writeFileSync(abs, JSON.stringify(j, null, 2) + "\n");
  console.log(`Bumped ${rel} → ${newVersion}`);
}

// DXT manifest: bump both `version` and the version pinned in mcp_config.args.
const dxtManifestRel = "packages/mcp-server/dxt/manifest.json";
const dxtAbs = path.join(repoRoot, dxtManifestRel);
const dxt = JSON.parse(fs.readFileSync(dxtAbs, "utf8"));
dxt.version = newVersion;
if (Array.isArray(dxt?.server?.mcp_config?.args)) {
  dxt.server.mcp_config.args = dxt.server.mcp_config.args.map((a) =>
    /^pluginos@/.test(a) ? `pluginos@${newVersion}` : a
  );
}
fs.writeFileSync(dxtAbs, JSON.stringify(dxt, null, 2) + "\n");
console.log(`Bumped ${dxtManifestRel} → ${newVersion}`);

// Claude Code plugin MCP config: pin the version spec so sessions cannot drift.
const mcpRel = "packages/claude-plugin/.mcp.json";
const mcpAbs = path.join(repoRoot, mcpRel);
const mcp = JSON.parse(fs.readFileSync(mcpAbs, "utf8"));
mcp.mcpServers.pluginos.args = ["-y", `pluginos@${newVersion}`];
fs.writeFileSync(mcpAbs, JSON.stringify(mcp, null, 2) + "\n");
console.log(`Bumped ${mcpRel} → pluginos@${newVersion}`);

// MCP Registry manifest: top-level version and the npm package entry.
const serverJsonRel = "packages/mcp-server/server.json";
const serverJsonAbs = path.join(repoRoot, serverJsonRel);
const serverJson = JSON.parse(fs.readFileSync(serverJsonAbs, "utf8"));
serverJson.version = newVersion;
if (Array.isArray(serverJson.packages) && serverJson.packages[0]) {
  serverJson.packages[0].version = newVersion;
}
fs.writeFileSync(serverJsonAbs, JSON.stringify(serverJson, null, 2) + "\n");
console.log(`Bumped ${serverJsonRel} → ${newVersion}`);

// Cursor plugin MCP config: same exact pin as the Claude plugin.
const cursorMcpRel = ".cursor-plugin/mcp.json";
const cursorMcpAbs = path.join(repoRoot, cursorMcpRel);
const cursorMcp = JSON.parse(fs.readFileSync(cursorMcpAbs, "utf8"));
cursorMcp.mcpServers.pluginos.args = ["-y", `pluginos@${newVersion}`];
fs.writeFileSync(cursorMcpAbs, JSON.stringify(cursorMcp, null, 2) + "\n");
console.log(`Bumped ${cursorMcpRel} → pluginos@${newVersion}`);

// README "Add to Cursor" deeplink (marker block).
require("./cursor-deeplink.cjs").writeReadme(newVersion);

// Figma plugin install blocks (README + INSTALL marker blocks).
require("./bridge-install.cjs").writeAll(newVersion);

// JSON.stringify output differs from prettier's layout; reformat so format:check stays green.
require("node:child_process").execFileSync(
  "npx",
  [
    "prettier",
    "--write",
    mcpRel,
    dxtManifestRel,
    serverJsonRel,
    cursorMcpRel,
    ".cursor-plugin/plugin.json",
    "README.md",
    "INSTALL.md",
  ],
  {
    cwd: repoRoot,
    stdio: "inherit",
  }
);
