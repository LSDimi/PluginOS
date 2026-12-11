import { describe, it, expect } from "vitest";
import { noFocusChangeRule } from "../rules/no-focus-change.js";
import { runLint } from "../index.js";

const MESSAGE =
  "Moves the user's view: use page.loadAsync() to reach other pages; only the reveal op may change page, selection or viewport.";

describe("no-focus-change rule", () => {
  const cases: Array<[string, string]> = [
    ["setCurrentPageAsync", "await figma.setCurrentPageAsync(page);"],
    ["currentPage assignment", "figma.currentPage = page;"],
    ["viewport center", "figma.viewport.center = { x: 0, y: 0 };"],
    ["viewport zoom", "figma.viewport.zoom = 2;"],
    ["scrollAndZoomIntoView", "figma.viewport.scrollAndZoomIntoView([node]);"],
    ["selection assignment", "figma.currentPage.selection = [node];"],
  ];

  for (const [label, code] of cases) {
    it(`warns on ${label}`, () => {
      const results = noFocusChangeRule.check(`const a = 1;\n${code}`);
      expect(results).toHaveLength(1);
      expect(results[0].ruleId).toBe("no-focus-change");
      expect(results[0].severity).toBe("warn");
      expect(results[0].line).toBe(2);
      expect(results[0].message).toBe(MESSAGE);
    });
  }

  it("is silent on page.loadAsync()", () => {
    expect(noFocusChangeRule.check("await page.loadAsync();")).toEqual([]);
  });

  it("is silent on reading figma.currentPage.selection", () => {
    expect(
      noFocusChangeRule.check(
        "const sel = figma.currentPage.selection;\nif (figma.currentPage.selection.length === 0) return [];\nconst p = figma.currentPage;"
      )
    ).toEqual([]);
  });

  it("is silent on local variables and arrow params named currentPage / selection", () => {
    expect(
      noFocusChangeRule.check(
        "const currentPage = figma.currentPage;\nlet currentPage = null;\npages.map(currentPage => currentPage.name);\nconst f = (selection) => selection.length;\nitems.map(s => s.selection => 1);\nconst names = nodes.map((n) => n.selection => n);"
      )
    ).toEqual([]);
  });

  it("is registered in the default ruleset", () => {
    expect(runLint("figma.currentPage = p;").some((r) => r.ruleId === "no-focus-change")).toBe(
      true
    );
  });
});
