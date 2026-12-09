import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");

describe("plugin.json", () => {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, ".claude-plugin/plugin.json"), "utf-8"));

  it("has required fields", () => {
    expect(manifest.name).toBe("pluginos");
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    expect(manifest.description).toBeTruthy();
    expect(manifest.license).toBe("MIT");
  });

  it("has author with name and url", () => {
    expect(manifest.author).toBeDefined();
    expect(manifest.author.name).toBeTruthy();
    expect(manifest.author.url).toMatch(/^https?:\/\//);
  });

  it("has repository as a github url string", () => {
    expect(typeof manifest.repository).toBe("string");
    expect(manifest.repository).toMatch(/github\.com/);
  });

  it("version matches package.json", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf-8"));
    expect(manifest.version).toBe(pkg.version);
  });
});

describe(".mcp.json", () => {
  const mcp = JSON.parse(readFileSync(resolve(ROOT, ".mcp.json"), "utf-8"));

  it("has pluginos server entry", () => {
    expect(mcp.mcpServers).toBeDefined();
    expect(mcp.mcpServers.pluginos).toBeDefined();
  });

  it("spawns pluginos via npx pinned to the package version", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf-8"));
    const server = mcp.mcpServers.pluginos;
    expect(server.command).toBe("npx");
    expect(server.args[0]).toBe("-y");
    expect(server.args[1]).toBe("pluginos@" + pkg.version);
  });
});
