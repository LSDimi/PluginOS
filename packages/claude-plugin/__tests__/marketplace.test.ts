import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const REPO_ROOT = resolve(ROOT, "../..");

describe("marketplace.json", () => {
  const marketplace = JSON.parse(
    readFileSync(resolve(REPO_ROOT, ".claude-plugin/marketplace.json"), "utf-8")
  );
  const entry = marketplace.plugins.find((p: { name: string }) => p.name === "pluginos");

  it("pluginos entry follows the release branch at packages/claude-plugin", () => {
    expect(entry).toBeDefined();
    expect(entry.source).toMatchObject({
      source: "git-subdir",
      url: "https://github.com/LSDimi/PluginOS.git",
      path: "packages/claude-plugin",
      ref: "release",
    });
  });

  it("description has no unpublished Figma Community link", () => {
    expect(marketplace.metadata.description).not.toContain("figma.com/community/plugin/");
    expect(marketplace.metadata.description).toContain("https://github.com/LSDimi/PluginOS#readme");
  });

  it("claude-plugin has no bin/ directory", () => {
    expect(existsSync(resolve(ROOT, "bin"))).toBe(false);
  });
});
