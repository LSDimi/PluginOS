import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

const OPS_DIR = join(__dirname, "..");
// reveal.ts (Task 3) is the only op allowed to move the user's view.
const ALLOW = new Set(["reveal.ts"]);

// `viewport.` is matched as a property access (`viewport.zoom`), not prose
// such as "without moving your viewport." in hint strings.
const FORBIDDEN: Array<[string, RegExp]> = [
  ["setCurrentPageAsync", /setCurrentPageAsync/],
  ["currentPage =", /\.\s*currentPage\s*=(?![=>])/],
  ["viewport.", /viewport\.[A-Za-z_$]/],
  [".selection =", /\.\s*selection\s*=(?![=>])/],
];

function opFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__") continue;
      out.push(...opFiles(full));
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !ALLOW.has(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("built-in ops never move the user's view", () => {
  const files = opFiles(OPS_DIR);

  it("finds op source files", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  for (const [label, re] of FORBIDDEN) {
    it(`no op contains ${label}`, () => {
      const offenders = files.filter((f) => re.test(readFileSync(f, "utf8")));
      expect(offenders).toEqual([]);
    });
  }

  it("the patterns ignore locals and arrow params", () => {
    const sample =
      "const currentPage = figma.currentPage;\npages.map(currentPage => currentPage.id);\nitems.map((x) => x.selection => 1);\nif (a.selection == b) {}";
    for (const [, re] of FORBIDDEN) expect(re.test(sample)).toBe(false);
  });

  it("the patterns catch real focus calls", () => {
    const sample =
      "await figma.setCurrentPageAsync(p);\nfigma.currentPage = p;\nfigma.viewport.zoom = 2;\npage.selection = [n];";
    for (const [, re] of FORBIDDEN) expect(re.test(sample)).toBe(true);
  });
});
