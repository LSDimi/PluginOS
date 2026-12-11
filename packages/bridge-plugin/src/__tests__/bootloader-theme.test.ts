import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("bootloader theme capture", () => {
  const source = readFileSync(join(__dirname, "..", "bootloader.html"), "utf8");

  it("sets __POS_FIGMA_THEME__ from the figma-dark html class before document.open()", () => {
    const set = source.indexOf("__POS_FIGMA_THEME__");
    const open = source.indexOf("document.open()");
    expect(set).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(-1);
    expect(set).toBeLessThan(open);
    expect(source).toContain("classList.contains('figma-dark')");
  });
});
