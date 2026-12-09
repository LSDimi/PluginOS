import { describe, it, expect } from "vitest";
import { isCompatibleProtocol } from "../../ui/version-check";

describe("protocol compatibility", () => {
  it("accepts the plugin's own protocol", () => {
    expect(isCompatibleProtocol(1)).toBe(true);
  });

  it("rejects any other protocol", () => {
    expect(isCompatibleProtocol(2)).toBe(false);
    expect(isCompatibleProtocol(0)).toBe(false);
  });

  it("rejects a missing protocol (pre-1.0 hello)", () => {
    expect(isCompatibleProtocol(undefined as unknown as number)).toBe(false);
  });
});
