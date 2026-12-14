import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const TOKENS = readFileSync(resolve(here, "../../ui/tokens.cjs"), "utf-8");
const UI = readFileSync(resolve(here, "../../ui.html"), "utf-8");

function block(selector: string): string {
  const start = TOKENS.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return TOKENS.slice(start, TOKENS.indexOf("}", start));
}

function token(css: string, name: string): string {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
  if (!m) throw new Error(`--${name} is not a plain hex colour`);
  return m[1];
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const STATES = ["success", "warn", "error", "running"];

describe("status pill contrast", () => {
  for (const [theme, selector] of [
    ["light", ":root"],
    ["dark", '[data-theme="dark"]'],
  ] as const) {
    for (const state of STATES) {
      it(`${state} pill text meets WCAG AA (4.5:1) in ${theme}`, () => {
        const css = block(selector);
        const fg = token(css, `po-pill-${state}-fg`);
        const bg = token(css, `po-pill-${state}-bg`);
        expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("the pill states use the pill tokens, not Figma's success/warning/danger pairs", () => {
    for (const [state, token] of [
      ["connected", "success"],
      ["connecting", "warn"],
      ["mismatch", "error"],
      ["running", "running"],
    ]) {
      const rule =
        UI.match(new RegExp(`\\.pill\\[data-state="${state}"\\] \\{([^}]*)\\}`))?.[1] ?? "";
      expect(rule).toContain(`var(--po-pill-${token}-bg)`);
      expect(rule).toContain(`var(--po-pill-${token}-fg)`);
    }
  });

  it("the update-ready note uses a tested pill pair", () => {
    const rule = UI.match(/\.update-note \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("var(--po-pill-running-bg)");
    expect(rule).toContain("var(--po-pill-running-fg)");
  });
});
