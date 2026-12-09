#!/usr/bin/env node
/**
 * Verifies that all PluginOS packages + the Claude plugin manifest share the
 * same version string. Run in CI to catch forgotten bumps.
 */
const fs = require("fs");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");

const targets = [
  {
    label: "packages/mcp-server/package.json",
    path: "packages/mcp-server/package.json",
    field: "version",
  },
  { label: "packages/shared/package.json", path: "packages/shared/package.json", field: "version" },
  {
    label: "packages/bridge-plugin/package.json",
    path: "packages/bridge-plugin/package.json",
    field: "version",
  },
  {
    label: "packages/claude-plugin/package.json",
    path: "packages/claude-plugin/package.json",
    field: "version",
  },
  {
    label: "packages/claude-plugin/.claude-plugin/plugin.json",
    path: "packages/claude-plugin/.claude-plugin/plugin.json",
    field: "version",
  },
  { label: ".cursor-plugin/plugin.json", path: ".cursor-plugin/plugin.json", field: "version" },
  {
    label: "packages/mcp-server/dxt/manifest.json",
    path: "packages/mcp-server/dxt/manifest.json",
    field: "version",
  },
  {
    label: "packages/mcp-server/server.json",
    path: "packages/mcp-server/server.json",
    field: "version",
  },
];

const readings = targets.map((t) => {
  const abs = path.join(repoRoot, t.path);
  const json = JSON.parse(fs.readFileSync(abs, "utf8"));
  return { label: t.label, version: json[t.field] };
});

// Pinned specs: the DXT args and the plugin .mcp.json must pin pluginos@<version>.
const pinSources = [
  {
    label: "packages/mcp-server/dxt/manifest.json (args)",
    path: "packages/mcp-server/dxt/manifest.json",
    args: (j) => j?.server?.mcp_config?.args,
  },
  {
    label: "packages/claude-plugin/.mcp.json (args)",
    path: "packages/claude-plugin/.mcp.json",
    args: (j) => j?.mcpServers?.pluginos?.args,
  },
  {
    label: ".cursor-plugin/mcp.json (args)",
    path: ".cursor-plugin/mcp.json",
    args: (j) => j?.mcpServers?.pluginos?.args,
  },
];
for (const p of pinSources) {
  const json = JSON.parse(fs.readFileSync(path.join(repoRoot, p.path), "utf8"));
  const spec = (p.args(json) || []).find((a) => /^pluginos@/.test(a));
  readings.push({ label: p.label, version: spec ? spec.slice("pluginos@".length) : "(unpinned)" });
}

// MCP Registry manifest: the npm package entry must carry the same version.
const registryJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "packages/mcp-server/server.json"), "utf8")
);
readings.push({
  label: "packages/mcp-server/server.json (packages[0])",
  version: registryJson?.packages?.[0]?.version ?? "(missing)",
});

// README "Add to Cursor" deeplink must decode to the pinned version.
{
  const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
  const m = readme.match(
    /cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?[^)\s]*config=([^)\s&]+)/
  );
  let version = "(missing)";
  if (m) {
    try {
      const cfg = JSON.parse(Buffer.from(decodeURIComponent(m[1]), "base64").toString("utf8"));
      const spec = (cfg.args || []).find((a) => /^pluginos@/.test(a));
      version = spec ? spec.slice("pluginos@".length) : "(unpinned)";
    } catch {
      version = "(undecodable)";
    }
  }
  readings.push({ label: "README.md (Add to Cursor deeplink)", version });
}

const versions = new Set(readings.map((r) => r.version));

if (versions.size !== 1) {
  console.error("[check-version-lockstep] ✖ Versions are out of sync:");
  for (const r of readings) {
    console.error(`  ${r.version.padEnd(10)} ${r.label}`);
  }
  console.error(
    "\nRun `npm version <v> -w packages/mcp-server` then `node scripts/bump-lockstep.cjs`."
  );
  process.exit(1);
}

const [version] = readings.map((r) => r.version);
console.log(`[check-version-lockstep] ✓ All ${readings.length} manifests share version ${version}`);
