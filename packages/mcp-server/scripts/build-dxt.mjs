#!/usr/bin/env node
import { readFileSync, mkdirSync, existsSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const dxtDir = join(pkgRoot, "dxt");
const distDir = join(pkgRoot, "dist");
const outFile = join(distDir, "pluginos.mcpb");
const legacyFile = join(distDir, "pluginos.dxt");

const manifestPath = join(dxtDir, "manifest.json");
const iconPath = join(dxtDir, "icon.png");

if (!existsSync(manifestPath)) {
  console.error(`[build-dxt] missing ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));

if (manifest.version !== pkg.version) {
  console.error(
    `[build-dxt] version mismatch: manifest=${manifest.version} package=${pkg.version}`
  );
  process.exit(1);
}

if (Array.isArray(manifest?.server?.mcp_config?.args)) {
  const versioned = manifest.server.mcp_config.args.find((a) => /^pluginos@/.test(a));
  if (versioned && versioned !== `pluginos@${pkg.version}`) {
    console.error(
      `[build-dxt] manifest mcp_config args pin ${versioned} but package is ${pkg.version}`
    );
    process.exit(1);
  }
}

mkdirSync(distDir, { recursive: true });

// The one-file installer is self-contained: Claude Desktop runs it with its
// own Node.js, so the server and every npm dependency are bundled into one
// file, next to the Figma plugin files it installs on first start.
const bridgeDir = join(distDir, "bridge");
const BRIDGE_FILES = ["manifest.json", "code.js", "ui.html", "bootloader.html"];
for (const f of BRIDGE_FILES) {
  if (!existsSync(join(bridgeDir, f))) {
    console.error(`[build-dxt] missing ${join(bridgeDir, f)}: run npm run build first`);
    process.exit(1);
  }
}
const bundleFile = join(distDir, "mcpb", "server", "index.js");
await build({
  entryPoints: [join(pkgRoot, "src", "index.ts")],
  outfile: bundleFile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  // ws loads these optional speed-ups in a try/catch; leave them out.
  external: ["bufferutil", "utf-8-validate"],
  banner: {
    js: "import { createRequire as __pluginosRequire } from 'node:module'; const require = __pluginosRequire(import.meta.url);",
  },
  logLevel: "warning",
});

const zip = new AdmZip();
zip.addLocalFile(manifestPath);
if (existsSync(iconPath)) zip.addLocalFile(iconPath);
zip.addLocalFile(bundleFile, "server");
// The daemon serves the plugin UI from next to its own file.
zip.addLocalFile(join(bridgeDir, "ui.html"), "server");
for (const f of BRIDGE_FILES) zip.addLocalFile(join(bridgeDir, f), "server/bridge");
zip.writeZip(outFile);

copyFileSync(outFile, legacyFile);

console.log(`[build-dxt] wrote ${outFile} and ${legacyFile}`);
