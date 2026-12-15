import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const read = (f: string) => readFileSync(join(root, f), "utf-8");
// Plan 3 shipped in 1.0.0-beta.4; its notes live under that heading.
const unreleased = () => {
  const c = read("CHANGELOG.md");
  const start = c.search(/^## 1\.0\.0-beta\.4\b/m);
  if (start < 0) return "";
  const end = c.indexOf("\n## ", start + 5);
  return c.slice(start, end < 0 ? undefined : end);
};
// The operations table moved from README.md to REFERENCE.md.
const row = (op: string) =>
  read("REFERENCE.md")
    .split("\n")
    .find((l) => l.startsWith(`| \`${op}\``))!;

describe("Plan 3 docs", () => {
  it("CHANGELOG notes the per-script PluginOS prelude breaking a user's own PluginOS", () => {
    expect(unreleased()).toMatch(/per[- ]script[^\n]*`(const|let)`[^\n]*PluginOS/);
  });

  it("CHANGELOG keeps the doctor @next change out of the theme bullet", () => {
    const lines = unreleased().split("\n");
    const theme = lines.find((l) => l.includes("Panel follows Figma's theme"))!;
    expect(theme).not.toContain("doctor");
    expect(lines.some((l) => l.startsWith("- ") && l.includes("pluginos@next"))).toBe(true);
  });

  it("REFERENCE overview row lists what overview returns", () => {
    expect(row("overview")).not.toContain("node counts");
    for (const w of ["pages", "frames", "components", "variables", "styles"]) {
      expect(row("overview")).toContain(w);
    }
  });

  it("REFERENCE screenshot row: one node, node_id or first selected", () => {
    expect(row("screenshot")).not.toContain("selected or named nodes");
    expect(row("screenshot")).toMatch(/one node/);
    expect(row("screenshot")).toMatch(/node_id|first selected/);
  });
});
