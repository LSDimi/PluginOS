import { describe, it, expect } from "vitest";
import { legacyUpgradeHtml } from "../legacy-upgrade-page.js";
import { bridgeManifestPath, bridgeTargetDir } from "../bridge-paths.js";

const PROMPT =
  'Update the PluginOS Figma bridge: run "npx -y pluginos@1.2.3 install" in a terminal, then tell me to run PluginOS Bridge again in Figma.';
const escaped = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

describe("bridge paths", () => {
  it("joins with the platform's own separator", () => {
    expect(bridgeTargetDir("/Users/dimi", "darwin")).toBe("/Users/dimi/.pluginos/bridge");
    expect(bridgeManifestPath("C:\\Users\\Dimi", "win32")).toBe(
      "C:\\Users\\Dimi\\.pluginos\\bridge\\manifest.json"
    );
  });
});

describe("legacyUpgradeHtml per platform", () => {
  it("darwin: real path, Finder tip, already-imported note, agent prompt, copy buttons", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "darwin", home: "/Users/dimi" });
    expect(html).toContain("/Users/dimi/.pluginos/bridge/manifest.json");
    expect(html).not.toContain("~/.pluginos");
    expect(html).toContain("press ⌘⇧G and paste the path");
    expect(html).toContain(
      "Already imported PluginOS Bridge from this folder? Just run it again after step 1."
    );
    expect(html).toContain("npx -y pluginos@1.2.3 install");
    expect(html).toContain(escaped(PROMPT));
    expect(html).toContain("Copy prompt for your AI agent");
    expect(html).toContain("navigator.clipboard");
    expect(html).toContain('data-copy="cmd"');
    expect(html).toContain('data-copy="path"');
  });

  it("win32: backslash path with drive letter, no Finder tip, still the note and prompt", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "win32", home: "C:\\Users\\Dimi" });
    expect(html).toContain("C:\\Users\\Dimi\\.pluginos\\bridge\\manifest.json");
    expect(html).not.toContain("⌘⇧G");
    expect(html).not.toContain("hidden in Finder");
    expect(html).toContain("Already imported PluginOS Bridge from this folder?");
    expect(html).toContain(escaped(PROMPT));
  });

  it("linux gets no Finder tip either", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "linux", home: "/home/d" });
    expect(html).toContain("/home/d/.pluginos/bridge/manifest.json");
    expect(html).not.toContain("⌘⇧G");
  });
});
