import type { LintRule, LintResult } from "../types.js";

// Calls that move the designer's page, selection or viewport. The plugin's
// focus guard throws PLUGINOS_FOCUS_GUARD on these; the rule warns up front.
// Assignments need a property access and exclude `==` / `=>`, so locals and
// arrow params named currentPage / selection don't match.
const PATTERNS: RegExp[] = [
  /\bsetCurrentPageAsync\s*\(/,
  /\.\s*currentPage\s*=(?![=>])/,
  /\bviewport\s*\.\s*(center|zoom)\s*=(?![=>])/,
  /\bscrollAndZoomIntoView\s*\(/,
  /\.\s*selection\s*=(?![=>])/,
];

const MESSAGE =
  "Moves the user's view: use page.loadAsync() to reach other pages; only the reveal op may change page, selection or viewport.";

export const noFocusChangeRule: LintRule = {
  id: "no-focus-change",
  severity: "warn",
  check(code: string): LintResult[] {
    const out: LintResult[] = [];
    const lines = code.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (PATTERNS.some((re) => re.test(lines[i]))) {
        out.push({ ruleId: "no-focus-change", severity: "warn", line: i + 1, message: MESSAGE });
      }
    }
    return out;
  },
};
