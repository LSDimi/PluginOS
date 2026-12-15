import { describe, it, expect } from "vitest";
import { olderThan, isSemver } from "../index.js";

describe("olderThan", () => {
  it("follows semver precedence including prereleases", () => {
    expect(olderThan("1.0.0-beta.6", "1.0.0-beta.7")).toBe(true);
    expect(olderThan("1.0.0-beta.9", "1.0.0-beta.10")).toBe(true);
    expect(olderThan("1.0.0-beta.7", "1.0.0")).toBe(true);
    expect(olderThan("1.0.0", "1.0.0-beta.7")).toBe(false);
    expect(olderThan("1.2.3", "1.2.3")).toBe(false);
  });
});

describe("isSemver", () => {
  it("accepts versions and rejects placeholders", () => {
    expect(isSemver("1.0.0-beta.6")).toBe(true);
    expect(isSemver("1.2.3")).toBe(true);
    expect(isSemver("—")).toBe(false);
    expect(isSemver("unknown")).toBe(false);
  });
});
