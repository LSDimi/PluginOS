import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DiscoveryInfo } from "@pluginos/shared";
import { decideRole } from "../role.js";
import { getPackageVersion } from "../version.js";

function info(overrides: Partial<DiscoveryInfo> = {}): DiscoveryInfo {
  return {
    product: "pluginos",
    protocol: 1,
    role: "daemon",
    packageVersion: "1.3.0",
    startedAt: 1,
    pluginPort: 9500,
    controlPort: 9499,
    ...overrides,
  };
}

describe("decideRole", () => {
  beforeEach(() => {
    vi.stubEnv("PLUGINOS_PACKAGE_VERSION_OVERRIDE", "1.0.0");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("attaches to a same-protocol daemon whatever its package version", async () => {
    expect(getPackageVersion()).toBe("1.0.0");
    const live = info({ protocol: 1, packageVersion: "1.3.0" });
    const decision = await decideRole({ controlPort: 9499, probe: async () => live });
    expect(decision).toEqual({ mode: "attach", port: 9499, info: live });
  });

  it("reports incompatible for a different protocol", async () => {
    const live = info({ protocol: 2 });
    const decision = await decideRole({ controlPort: 9499, probe: async () => live });
    expect(decision).toEqual({ mode: "incompatible", info: live });
  });

  it("reports foreign when the control port answers but is not PluginOS", async () => {
    const decision = await decideRole({ controlPort: 9499, probe: async () => "foreign" });
    expect(decision).toEqual({ mode: "foreign", port: 9499 });
  });

  it("hosts when nothing listens on the control port", async () => {
    const decision = await decideRole({ controlPort: 9499, probe: async () => null });
    expect(decision).toEqual({ mode: "host" });
  });

  it("probes the given control port", async () => {
    const probe = vi.fn(async () => null);
    await decideRole({ controlPort: 9741, probe });
    expect(probe).toHaveBeenCalledWith(9741);
  });
});
