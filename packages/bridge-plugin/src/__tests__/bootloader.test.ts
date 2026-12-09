import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("bootloader ui fetch", () => {
  const source = readFileSync(join(__dirname, "..", "bootloader.html"), "utf8");

  it("fetches /ui.html?protocol=1 so 0.x plugins get the upgrade page instead", () => {
    expect(source).toContain("/ui.html?protocol=1");
  });

  it("has no bare /ui.html fetch", () => {
    expect(source).not.toMatch(/\/ui\.html'/);
    expect(source).not.toMatch(/\/ui'/);
  });
});
