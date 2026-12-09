#!/usr/bin/env node
/**
 * Derives release metadata from a git tag. A tag containing "-" is a
 * prerelease (npm dist-tag "next"); only plain vX.Y.Z gets "latest".
 * CLI: node scripts/release-meta.cjs <tag>  -> key=value lines for $GITHUB_OUTPUT.
 */
const fs = require("fs");
const path = require("path");

function releaseMeta(tag, packageVersion) {
  const version = String(tag).replace(/^v/, "");
  if (version !== packageVersion) {
    throw new Error(`tag ${tag} does not match package version ${packageVersion}`);
  }
  const prerelease = version.includes("-");
  return { version, prerelease, distTag: prerelease ? "next" : "latest" };
}

module.exports = { releaseMeta };

if (require.main === module) {
  const tag = process.argv[2];
  if (!tag) {
    console.error("usage: release-meta.cjs <tag>");
    process.exit(1);
  }
  try {
    const pkgPath = path.resolve(__dirname, "..", "packages", "mcp-server", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const m = releaseMeta(tag, pkg.version);
    console.log(`version=${m.version}`);
    console.log(`prerelease=${m.prerelease}`);
    console.log(`dist_tag=${m.distTag}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
