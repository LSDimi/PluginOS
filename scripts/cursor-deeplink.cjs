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

function cursorDeeplink(version) {
  const config = JSON.stringify({ command: "npx", args: ["-y", `pluginos@${version}`] });
  const b64 = Buffer.from(config, "utf8").toString("base64");
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=pluginos&config=${encodeURIComponent(b64)}`;
}

function markerBlock(version) {
  return `${START}\n[![Add to Cursor](${BADGE})](${cursorDeeplink(version)})\n${END}`;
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

module.exports = { cursorDeeplink, markerBlock, writeReadme, START, END };
