import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(join(repoRoot, "packages/mcp-server/package.json"), "utf8"));
const { FILES, markers, markerBlock, pinnedVersion } = require(
  join(repoRoot, "scripts/bridge-install.cjs")
);
const { markerBlock: cursorBlock } = require(join(repoRoot, "scripts/cursor-deeplink.cjs"));

describe("Figma plugin install blocks", () => {
  for (const { rel, id } of FILES as Array<{ rel: string; id: string }>) {
    it(`${rel} block pins the current version and the re-import step`, () => {
      const src = readFileSync(join(repoRoot, rel), "utf8");
      const m = markers(id);
      const block = src.slice(src.indexOf(m.start), src.indexOf(m.end));
      expect(block.length).toBeGreaterThan(0);
      expect(pinnedVersion(block)).toBe(pkg.version);
      expect(block).toContain(`npx -y pluginos@${pkg.version} install`);
      expect(block).toContain("Import plugin from manifest");
      expect(block).toContain("~/.pluginos/bridge/manifest.json");
      expect(block).not.toContain("@latest");
    });
  }

  it("generator pins the version it is given", () => {
    const block: string = markerBlock("2.3.4", "bridge-install");
    expect(pinnedVersion(block)).toBe("2.3.4");
  });

  it("INSTALL.md troubleshooting covers the old-plugin page", () => {
    const src = readFileSync(join(repoRoot, "INSTALL.md"), "utf8");
    expect(src).toContain("PluginOS 1.0 needs the updated Figma plugin");
  });
});

describe("Cursor block beta note", () => {
  it("prefixes (1.0 beta) only for prerelease versions", () => {
    expect(cursorBlock("1.0.0-beta.2")).toContain("(1.0 beta)");
    expect(cursorBlock("1.0.0")).not.toContain("(1.0 beta)");
  });
});
