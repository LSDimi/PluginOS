import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const server = JSON.parse(readFileSync(join(root, "server.json"), "utf8"));

describe("MCP Registry manifest (server.json)", () => {
  it("uses the registry name declared in package.json mcpName", () => {
    expect(server.name).toBe("io.github.LSDimi/pluginos");
    expect(pkg.mcpName).toBe("io.github.LSDimi/pluginos");
  });

  it("keeps the description within the 100 char registry limit", () => {
    expect(server.description.length).toBeGreaterThan(0);
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it("pins the same version as package.json", () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
  });

  it("describes the npm stdio package", () => {
    expect(server.packages[0].registryType).toBe("npm");
    expect(server.packages[0].identifier).toBe("pluginos");
    expect(server.packages[0].transport.type).toBe("stdio");
    expect(server.repository).toEqual({
      url: "https://github.com/LSDimi/PluginOS",
      source: "github",
    });
  });
});
