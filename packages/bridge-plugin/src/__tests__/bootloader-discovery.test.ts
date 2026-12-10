import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { FETCH_TIMEOUT_MS } from "../discovery";

/**
 * Tripwire for the bootloader's server-selection policy.
 *
 * The bootloader fetches ui.html over HTTP. Pre-1.0 servers serve /ui.html
 * too, so a blind first-200-wins scan would load a stale UI from an old
 * server. The bootloader must probe /pluginos first, apply the same filter as
 * discovery.ts (product "pluginos", matching protocol), rank daemon before
 * handover then newest, and only then fetch ui.html. These are source-level
 * assertions because the bootloader script is inline ES5 with no module
 * surface to unit-test.
 */
describe("bootloader discovery policy", () => {
  const source = readFileSync(join(__dirname, "..", "bootloader.html"), "utf8");

  it("probes /pluginos (not the pre-1.0 /state.json) as part of server selection", () => {
    expect(source).toContain("+ '/pluginos'");
    expect(source).not.toContain("/state.json");
  });

  it("applies the same product + protocol filter as discovery.ts", () => {
    expect(source).toContain("var PROTOCOL = " + PLUGINOS_PROTOCOL + ";");
    expect(source).toContain("b.product === 'pluginos'");
    expect(source).toContain("b.protocol === PROTOCOL");
  });

  it("gives each /pluginos probe the same 300 ms timeout as discovery.ts", () => {
    expect(FETCH_TIMEOUT_MS).toBe(300);
    expect(source).toContain("var PROBE_TIMEOUT_MS = " + FETCH_TIMEOUT_MS + ";");
    expect(source).toContain("ctl.abort()");
  });

  it("ranks role:daemon first, then newest startedAt", () => {
    expect(source).toContain("(a.role === 'daemon' ? 0 : 1) - (b.role === 'daemon' ? 0 : 1)");
    expect(source).toContain("b.startedAt - a.startedAt");
  });

  it("probes /pluginos before the ui.html fetch", () => {
    const probeIdx = source.indexOf("+ '/pluginos'");
    const uiFetchIdx = source.indexOf("+ '/ui.html?protocol=1'");
    expect(probeIdx).toBeGreaterThan(-1);
    expect(uiFetchIdx).toBeGreaterThan(-1);
    expect(probeIdx).toBeLessThan(uiFetchIdx);
  });

  it("never falls back to fetching ui.html from non-discovery (legacy) servers", () => {
    // If no 1.x daemon is up, the bootloader keeps its own setup screen
    // (instructions and a Retry button) instead of loading an old server's UI.
    expect(source).toContain("if (!ranked.length) return;");
  });
});
