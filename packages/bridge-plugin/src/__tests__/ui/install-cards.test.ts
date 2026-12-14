import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { installCardsHtml, mcpbUrl } = require("../../ui/install-cards.cjs");

describe("install block (bootloader + full UI)", () => {
  const html: string = installCardsHtml("1.0.0-beta.12");

  it("downloads the .mcpb that matches this plugin build, never releases/latest", () => {
    expect(mcpbUrl("1.0.0-beta.12")).toBe(
      "https://github.com/LSDimi/pluginos/releases/download/v1.0.0-beta.12/pluginos.mcpb"
    );
    expect(html).toContain('data-open-url="' + mcpbUrl("1.0.0-beta.12") + '"');
    expect(html).not.toContain("latest");
    expect(html).not.toContain(".dxt");
  });

  it("offers two paths by the app people use, with ordered next steps", () => {
    expect(html).toContain("Claude Desktop");
    expect(html).toContain("Cursor, Claude Code, Codex, VS Code (Copilot) or another app");
    expect(html).toContain("npx -y pluginos@1.0.0-beta.12 setup");
    expect(html).toContain("Quit your AI app completely and open it again.");
    expect(html.match(/This connects by itself\./g)).toHaveLength(2);
  });

  it("says plainly which popular apps cannot use it", () => {
    expect(html).toContain("ChatGPT and Grok can't use PluginOS yet");
  });

  it("has no element ids (it appears twice in ui.html)", () => {
    expect(html).not.toMatch(/\sid="/);
  });
});

describe("bootloader", () => {
  const source = readFileSync(join(__dirname, "../../bootloader.html"), "utf8");

  it("uses the shared install block, not the old vendor picker", () => {
    expect(source).toContain("<%= INSTALL_HTML %>");
    expect(source).not.toContain("data-agent");
    expect(source).not.toContain("pluginos.dxt");
  });

  it("keeps checking for the server and stops before swapping in the full UI", () => {
    expect(source).toContain("setInterval(tryFetchUI, POLL_MS)");
    const swap = source.indexOf("document.open()");
    expect(source.lastIndexOf("clearInterval(poll)", swap)).toBeGreaterThan(-1);
    expect(source).toContain("if (swapped || scanning) return;");
  });
});
