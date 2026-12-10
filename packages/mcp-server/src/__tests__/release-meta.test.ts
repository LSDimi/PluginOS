import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { releaseMeta } = require(join(here, "..", "..", "..", "..", "scripts", "release-meta.cjs"));

describe("releaseMeta", () => {
  it("treats a plain tag as stable/latest", () => {
    expect(releaseMeta("v1.0.0", "1.0.0")).toEqual({
      version: "1.0.0",
      prerelease: false,
      distTag: "latest",
    });
  });

  it("treats a beta tag as prerelease/next", () => {
    expect(releaseMeta("v1.0.0-beta.2", "1.0.0-beta.2")).toEqual({
      version: "1.0.0-beta.2",
      prerelease: true,
      distTag: "next",
    });
  });

  it("treats an rc tag as prerelease/next", () => {
    expect(releaseMeta("v1.0.0-rc.1", "1.0.0-rc.1")).toEqual({
      version: "1.0.0-rc.1",
      prerelease: true,
      distTag: "next",
    });
  });

  it("throws when the tag does not match the package version", () => {
    expect(() => releaseMeta("v1.0.1", "1.0.0")).toThrow(/does not match/);
  });
});
