import { describe, it, expect } from "vitest";
import { capResult, RESULT_CAP_BYTES } from "../result-cap.js";
import { okResult } from "../server.js";

const size = (o: unknown) => Buffer.byteLength(JSON.stringify(o));
const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `node-${i}`, m: "x".repeat(20) }));

describe("capResult", () => {
  it("returns a small result unchanged", () => {
    const obj = { a: [1, 2, 3] };
    expect(capResult(obj)).toBe(obj);
  });

  it("shrinks a top-level array and adds a hint", () => {
    const out = capResult({ issues: items(5000) }) as Record<string, unknown>;
    expect(size(out)).toBeLessThanOrEqual(RESULT_CAP_BYTES);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
    expect(out.truncated).toBe(true);
    expect(out._hint).toMatch(
      /^Result cut to 48 KB: issues shows \d+ of 5000\. Narrow with scope, node_ids or page_name, or page with start\.$/
    );
  });

  it("uses the caller's narrowing advice when given", () => {
    const out = capResult({ operations: items(5000) }, RESULT_CAP_BYTES, "Pass one category.") as {
      _hint: string;
    };
    expect(out._hint).toMatch(/operations shows \d+ of 5000\. Pass one category\.$/);
    expect(out._hint).not.toContain("node_ids");
  });

  it("shrinks nested arrays and names the largest path", () => {
    const out = capResult({ findings: { color: items(3000), spacing: items(2999) } }) as {
      findings: { color: unknown[]; spacing: unknown[] };
      _hint: string;
    };
    expect(size(out)).toBeLessThanOrEqual(RESULT_CAP_BYTES);
    expect(out.findings.color.length).toBeLessThan(3000);
    expect(out.findings.spacing.length).toBeLessThan(2999);
    expect(out._hint).toContain("findings.color shows");
    expect(out._hint).toContain("of 3000");
  });

  it("falls back to a preview when nothing can shrink", () => {
    const big = "y".repeat(100_000);
    const obj = { text: big };
    const out = capResult(obj) as Record<string, unknown>;
    expect(out.truncated).toBe(true);
    expect(out.bytes).toBe(size(obj));
    expect(out.preview).toBe(JSON.stringify(obj).slice(0, 2048));
    expect(out._hint).toBe("Result over 48 KB and not reducible; narrow the request.");
  });

  it("keeps top-level scalars and the prior _hint in the preview fallback", () => {
    const obj = {
      text: "y".repeat(100_000),
      journal_entry: "j_42",
      _note: "Also edited by S2 in the last 5 min.",
      cancelled: true,
      requestedTimeout: 30000,
      long: "z".repeat(300),
      _hint: "Prior hint.",
    };
    const out = capResult(obj) as Record<string, unknown>;
    expect(out).toMatchObject({
      journal_entry: "j_42",
      _note: "Also edited by S2 in the last 5 min.",
      cancelled: true,
      requestedTimeout: 30000,
      truncated: true,
    });
    expect(out.long).toBeUndefined();
    expect(out.text).toBeUndefined();
    expect(out._hint).toBe("Prior hint. Result over 48 KB and not reducible; narrow the request.");
  });

  it("copies at most ~1 KB of scalars into the preview fallback", () => {
    const obj: Record<string, unknown> = { text: "y".repeat(100_000) };
    for (let i = 0; i < 50; i++) obj[`k${i}`] = "v".repeat(150);
    const out = capResult(obj) as Record<string, unknown>;
    const { preview: _p, ...rest } = out;
    expect(Buffer.byteLength(JSON.stringify(rest))).toBeLessThan(1500);
    expect(out.k0).toBe("v".repeat(150));
  });

  it("keeps an existing _hint and appends the cap hint", () => {
    const out = capResult({ issues: items(5000), _hint: "Existing." }) as { _hint: string };
    expect(out._hint.startsWith("Existing. Result cut to 48 KB:")).toBe(true);
  });
});

describe("okResult applies the cap", () => {
  it("caps both structuredContent and the text mirror", () => {
    const r = okResult({ issues: items(5000) });
    expect(Buffer.byteLength((r.content[0] as { text: string }).text)).toBeLessThanOrEqual(
      RESULT_CAP_BYTES
    );
    expect(r.structuredContent?.truncated).toBe(true);
    expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual(r.structuredContent);
  });
});

describe("withCustomOps", () => {
  it("keeps the plugin's hint next to the recipe hint", async () => {
    const { withCustomOps } = await import("../server.js");
    const out = withCustomOps(
      { operations: [{ name: "a" }], total: 1, _hint: "Compact list." },
      "all",
      { entries: [], total: 0, hint: "Showing 50 of 60 recipes." }
    );
    expect(out._hint).toBe("Compact list. Showing 50 of 60 recipes.");
  });
});
