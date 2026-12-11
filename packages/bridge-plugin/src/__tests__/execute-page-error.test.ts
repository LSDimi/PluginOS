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
    expect(r.error).toBe(NOT_LOADED);
  });

  it("rewrites a loadAsync() mention", async () => {
    const r = await exec(`throw new Error("Please call page.loadAsync() before findAll");`);
    expect(r.error).toBe(NOT_LOADED);
  });

  it("leaves other errors untouched", async () => {
    const r = await exec(`throw new Error("boom");`);
    expect(r.error).not.toMatch(/PLUGINOS_PAGE_NOT_LOADED/);
    expect(r.error).toMatch(/boom/);
  });
});
