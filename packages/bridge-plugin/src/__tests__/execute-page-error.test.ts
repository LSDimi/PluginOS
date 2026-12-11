import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma } from "./helpers/mock-figma";
import { handleExecuteMessage } from "../handle-execute";

const NOT_LOADED =
  "PLUGINOS_PAGE_NOT_LOADED: that page isn't loaded yet. Call 'await page.loadAsync()' first, or use 'await PluginOS.pageByName(name)' / 'await PluginOS.allPages()'.";

let m: ReturnType<typeof installMockFigma>;
beforeEach(() => {
  m = installMockFigma();
});

const exec = (code: string) =>
  handleExecuteMessage({ id: "e1", type: "execute", code, timeout: 5000, readOnly: true }, m.figma);

describe("execute: page-not-loaded error rewrite", () => {
  it("rewrites the raw Figma message", async () => {
    const r = await exec(
      `throw new Error("Cannot access children on a page that has not been explicitly loaded. Call loadAsync() first.");`
    );
    expect(r.success).toBe(false);
    expect(r.error!.startsWith(NOT_LOADED)).toBe(true);
    expect(r.error).toContain(
      "(original: Cannot access children on a page that has not been explicitly loaded. Call loadAsync() first.)"
    );
  });

  it("rewrites a loadAsync() mention", async () => {
    const r = await exec(`throw new Error("Please call page.loadAsync() before findAll");`);
    expect(r.error!.startsWith(NOT_LOADED)).toBe(true);
    expect(r.error).toContain("(original: Please call page.loadAsync() before findAll)");
  });

  it("keeps only the first line, capped at 200 chars", async () => {
    const r = await exec(`throw new Error("loadAsync() " + "x".repeat(300) + "\\nsecond line");`);
    expect(r.error!.startsWith(NOT_LOADED)).toBe(true);
    expect(r.error).not.toContain("second line");
    expect(r.error!.length).toBeLessThan(NOT_LOADED.length + 220);
  });

  it("leaves other errors untouched", async () => {
    const r = await exec(`throw new Error("boom");`);
    expect(r.error).not.toMatch(/PLUGINOS_PAGE_NOT_LOADED/);
    expect(r.error).toMatch(/boom/);
  });
});
