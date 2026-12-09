#!/usr/bin/env node
/**
 * Builds the "Add to Cursor" install deeplink for the pinned pluginos version.
 * `--write` rewrites the README marker block with a Markdown button linking it.
 */
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");
const START = "<!-- cursor-deeplink:start -->";
const END = "<!-- cursor-deeplink:end -->";
const BADGE = "https://cursor.com/deeplink/mcp-install-dark.svg";

function configB64(version) {
  const config = JSON.stringify({ command: "npx", args: ["-y", `pluginos@${version}`] });
  return Buffer.from(config, "utf8").toString("base64");
}

/** Raw cursor:// deeplink (GitHub strips this scheme from README links). */
function cursorDeeplink(version) {
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=pluginos&config=${encodeURIComponent(configB64(version))}`;
}

/** https install link on cursor.com; safe to render in a GitHub README. */
function cursorWebLink(version) {
  return `https://cursor.com/en/install-mcp?name=pluginos&config=${encodeURIComponent(configB64(version))}`;
}

function markerBlock(version) {
  // Hand-laid to match prettier's layout (short arrays stay on one line).
  const snippet = [
    "{",
    '  "mcpServers": {',
    '    "pluginos": {',
    '      "command": "npx",',
    `      "args": ["-y", "pluginos@${version}"]`,
    "    }",
    "  }",
    "}",
  ].join("\n");
  const note = version.includes("-") ? ["(1.0 beta)", ""] : [];
  return [
    START,
    "",
    ...note,
    "```json",
    snippet,
    "```",
    "",
    `[![Add to Cursor](${BADGE})](${cursorWebLink(version)})`,
    "",
    END,
  ].join("\n");
}

function readVersion() {
  return require(path.join(repoRoot, "packages/mcp-server/package.json")).version;
}

function writeReadme(version = readVersion()) {
  const file = path.join(repoRoot, "README.md");
  const src = fs.readFileSync(file, "utf8");
  const re = new RegExp(`${START}[\\s\\S]*?${END}`);
  if (!re.test(src)) throw new Error("README.md is missing the cursor-deeplink marker block");
  fs.writeFileSync(
    file,
    src.replace(re, () => markerBlock(version))
  );
  console.log(`Updated README.md Add to Cursor link → pluginos@${version}`);
}

if (require.main === module) {
  if (process.argv.includes("--write")) writeReadme();
  else console.log(cursorDeeplink(readVersion()));
}

module.exports = { cursorDeeplink, cursorWebLink, markerBlock, writeReadme, START, END };
