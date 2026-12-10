import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const repoRoot = join(root, "..", "..");
const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const plugin = JSON.parse(readFileSync(join(repoRoot, ".cursor-plugin/plugin.json"), "utf8"));
const readme = readFileSync(join(repoRoot, "README.md"), "utf8");

describe("Cursor plugin", () => {
  it("declares the required manifest name", () => {
    expect(plugin.name).toBe("pluginos");
    expect(plugin.version).toBe(pkg.version);
  });

  it("validates against Cursor's vendored plugin.json schema", () => {
    const schema = JSON.parse(
      readFileSync(join(here, "fixtures/cursor-plugin.schema.json"), "utf8")
    );
    const ajv = new Ajv({ allErrors: true, strict: false });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    const ok = validate(plugin);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
    expect(plugin.author.url).toBeUndefined();
  });

  it("pins pluginos@<version> in the MCP server config", () => {
    const mcpPath = resolve(repoRoot, plugin.mcpServers);
    const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
    expect(mcp.mcpServers.pluginos.command).toBe("npx");
    expect(mcp.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${pkg.version}`]);
  });

  it("references the shared skill folder instead of copying it", () => {
    expect(plugin.skills.startsWith("./")).toBe(true);
    expect(plugin.skills).not.toContain("..");
    const skillsDir = resolve(repoRoot, plugin.skills);
    expect(skillsDir).toBe(join(repoRoot, "packages/claude-plugin/skills"));
    expect(existsSync(join(skillsDir, "pluginos-figma/SKILL.md"))).toBe(true);
    expect(existsSync(join(repoRoot, ".cursor-plugin/skills"))).toBe(false);
  });

  it("has no bin/ directory in the plugin folder", () => {
    expect(existsSync(join(repoRoot, ".cursor-plugin/bin"))).toBe(false);
  });
});

describe("cursorDeeplink", () => {
  const { cursorDeeplink, cursorWebLink } = require(join(repoRoot, "scripts/cursor-deeplink.cjs"));

  it("encodes the pinned npx config", () => {
    const url: string = cursorDeeplink("1.2.3");
    const prefix = "cursor://anysphere.cursor-deeplink/mcp/install?name=pluginos&config=";
    expect(url.startsWith(prefix)).toBe(true);
    const decoded = Buffer.from(decodeURIComponent(url.slice(prefix.length)), "base64").toString(
      "utf8"
    );
    expect(decoded).toBe('{"command":"npx","args":["-y","pluginos@1.2.3"]}');
  });

  it("builds an https install link with the same config", () => {
    const url: string = cursorWebLink("1.2.3");
    const prefix = "https://cursor.com/en/install-mcp?name=pluginos&config=";
    expect(url.startsWith(prefix)).toBe(true);
    const decoded = Buffer.from(decodeURIComponent(url.slice(prefix.length)), "base64").toString(
      "utf8"
    );
    expect(decoded).toBe('{"command":"npx","args":["-y","pluginos@1.2.3"]}');
  });

  it("README marker block carries the https link and a pinned JSON snippet", () => {
    const m = readme.match(/<!-- cursor-deeplink:start -->([\s\S]*?)<!-- cursor-deeplink:end -->/);
    expect(m).not.toBeNull();
    expect(m![1]).toContain(cursorWebLink(pkg.version));
    expect(m![1]).not.toContain("cursor://");
    expect(m![1]).toContain(`"pluginos@${pkg.version}"`);
    expect(m![1]).not.toContain("@latest");
  });
});
