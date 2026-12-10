import { describe, it, expect, vi, afterEach } from "vitest";
import { printGenericMcpConfig, runGenericAgent } from "../agents/generic.js";
import { getPackageVersion } from "../../version.js";

describe("printGenericMcpConfig", () => {
  const savedOverride = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  afterEach(() => {
    if (savedOverride === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = savedOverride;
  });

  it("pins the snippet to the running package version and never @latest", () => {
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = "9.8.7";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printGenericMcpConfig();
    const output = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("pluginos@9.8.7");
    expect(output).not.toContain("@latest");
    log.mockRestore();
  });

  it("prints the canonical JSON snippet to stdout", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printGenericMcpConfig();
    const output = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("mcpServers");
    expect(output).toContain("pluginos");
    expect(output).toContain("npx");
    expect(output).toContain(`pluginos@${getPackageVersion()}`);
    log.mockRestore();
  });

  it("includes common agent config locations", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printGenericMcpConfig();
    const output = log.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(output).toContain("Cursor");
    expect(output).toContain("Windsurf");
    log.mockRestore();
  });
});

describe("runGenericAgent", () => {
  it("returns exit code 0", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await runGenericAgent();
    expect(code).toBe(0);
    log.mockRestore();
  });
});
