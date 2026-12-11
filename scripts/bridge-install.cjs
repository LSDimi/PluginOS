#!/usr/bin/env node
/**
 * Generates the "install the Figma plugin from the pinned version" marker
 * blocks in README.md and INSTALL.md. `--write` rewrites them.
 */
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");

const FILES = [
  { rel: "README.md", id: "bridge-install" },
  { rel: "INSTALL.md", id: "bridge-install-install-md" },
];

const markers = (id) => ({ start: `<!-- ${id}:start -->`, end: `<!-- ${id}:end -->` });

function blockBody(version, id) {
  const lead =
    id === "bridge-install"
      ? "If you installed PluginOS with Claude Code or Cursor, install the Figma plugin from the same version:"
      : "**Update the Figma plugin.** Install the plugin that matches the version your Claude Code or Cursor install runs:";
  const lines = [
    lead,
    "",
    "```bash",
    `npx -y pluginos@${version} install`,
    "```",
    "",
    "Then in Figma: **Plugins → Development → Import plugin from manifest…** and choose `~/.pluginos/bridge/manifest.json`.",
  ];
  if (id === "bridge-install-install-md") {
    lines.push(
      "",
      "- On a Mac the `.pluginos` folder is hidden in Finder: in the file picker press ⌘⇧G and paste the path (`npx pluginos install` prints it). On Windows it is `%USERPROFILE%\\.pluginos\\bridge\\manifest.json`.",
      "- Already imported PluginOS Bridge from this folder? Just run it again after the install command; no need to import it twice."
    );
  }
  return lines.join("\n");
}

function markerBlock(version, id) {
  const m = markers(id);
  return [m.start, "", blockBody(version, id), "", m.end].join("\n");
}

/** Version pinned inside a block's text, or null. */
function pinnedVersion(block) {
  return block.match(/npx -y pluginos@(\S+) install/)?.[1] ?? null;
}

function readVersion() {
  return require(path.join(repoRoot, "packages/mcp-server/package.json")).version;
}

function writeAll(version = readVersion(), root = repoRoot) {
  for (const { rel, id } of FILES) {
    const file = path.join(root, rel);
    const src = fs.readFileSync(file, "utf8");
    const m = markers(id);
    const re = new RegExp(`${m.start}[\\s\\S]*?${m.end}`);
    if (!re.test(src)) throw new Error(`${rel} is missing the ${id} marker block`);
    fs.writeFileSync(
      file,
      src.replace(re, () => markerBlock(version, id))
    );
    console.log(`Updated ${rel} Figma plugin install block → pluginos@${version}`);
  }
}

if (require.main === module && process.argv.includes("--write")) writeAll();

module.exports = { FILES, markers, markerBlock, pinnedVersion, writeAll };
