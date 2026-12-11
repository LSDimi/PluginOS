import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SKILL = readFileSync(resolve(__dirname, "../skills/pluginos-figma/SKILL.md"), "utf-8");

describe("SKILL.md list_operations rule", () => {
  it("is categories-first, never 'once per session'", () => {
    expect(SKILL).not.toMatch(/once per session/);
    expect(SKILL).toContain("categories first, then the one category you need");
  });
});
