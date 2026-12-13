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

  it("never records light just because the figma-dark class is missing", () => {
    expect(source).not.toMatch(/contains\('figma-dark'\)\s*\?\s*'dark'\s*:\s*'light'/);
    expect(source).toContain("classList.contains('figma-light')");
    expect(source).toContain("--figma-color-bg");
  });

  it("keeps Figma's theme styles and class for the swapped-in UI, and reports the theme", () => {
    const open = source.indexOf("document.open()");
    for (const marker of [
      "__POS_FIGMA_STYLES__",
      "__POS_FIGMA_STYLE_IDS__",
      "__POS_FIGMA_CLASS__",
      "'UI_THEME'",
    ]) {
      const at = source.indexOf(marker);
      expect(at, marker).toBeGreaterThan(-1);
      expect(at, marker).toBeLessThan(open);
    }
  });
});
