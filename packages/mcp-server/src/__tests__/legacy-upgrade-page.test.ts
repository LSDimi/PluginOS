import { describe, it, expect } from "vitest";
import { legacyUpgradeHtml } from "../legacy-upgrade-page.js";
import { homedir } from "node:os";
import { bridgeManifestPath, bridgeTargetDir, displayManifestPath } from "../bridge-paths.js";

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
    const html = legacyUpgradeHtml("1.2.3", { platform: "darwin" });
    expect(html).toContain("~/.pluginos/bridge/manifest.json");
    expect(html).not.toContain("/Users/");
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

  it("win32: %USERPROFILE% path, no Finder tip, still the note and prompt", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "win32" });
    expect(html).toContain("%USERPROFILE%\\.pluginos\\bridge\\manifest.json");
    expect(html).not.toContain("⌘⇧G");
    expect(html).not.toContain("hidden in Finder");
    expect(html).toContain("Already imported PluginOS Bridge from this folder?");
    expect(html).toContain(escaped(PROMPT));
  });

  it("linux gets no Finder tip either", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "linux" });
    expect(html).toContain("~/.pluginos/bridge/manifest.json");
    expect(html).not.toContain("⌘⇧G");
  });
});

describe("privacy", () => {
  it("the page never contains the real home directory", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(legacyUpgradeHtml("1.2.3", { platform })).not.toContain(homedir());
    }
  });

  it("display path is generic per platform", () => {
    expect(displayManifestPath("darwin")).toBe("~/.pluginos/bridge/manifest.json");
    expect(displayManifestPath("win32")).toBe("%USERPROFILE%\\.pluginos\\bridge\\manifest.json");
  });

  it("the prompt-copy fallback reveals and selects the prompt", () => {
    const html = legacyUpgradeHtml("1.2.3", { platform: "darwin" });
    expect(html).toContain("el.hidden = false");
    expect(html).toContain("ta.focus();");
  });
});
