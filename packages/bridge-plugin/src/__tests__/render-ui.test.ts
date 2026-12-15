// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import { pillStateFor, pillTextFor, formatElapsed, type AppState } from "../ui/render-ui.js";
import { renderUI, stalestVersion } from "../ui/render-ui.js";
import { REOPEN_PLUGIN_NOTE, RUN_INSTALL_NOTE } from "@pluginos/shared";

describe("pillStateFor", () => {
  it("returns kind for non-connected variants", () => {
    expect(pillStateFor({ kind: "disconnected" })).toBe("disconnected");
    expect(pillStateFor({ kind: "connecting", lastKnownPort: 9500 })).toBe("connecting");
    expect(
      pillStateFor({
        kind: "mismatch",
        reason: "x",
        serverVersion: "0.4.3",
        pluginVersion: "0.4.2",
      })
    ).toBe("mismatch");
  });

  it("returns 'running' when connected with a running op", () => {
    expect(
      pillStateFor({
        kind: "connected",
        file: { name: "F", key: "k" },
        port: 9500,
        running: { name: "execute_figma", paramsPreview: "", startedAt: 0 },
      })
    ).toBe("running");
  });

  it("returns 'connected' when connected and idle", () => {
    expect(
      pillStateFor({
        kind: "connected",
        file: { name: "F", key: "k" },
        port: 9500,
        running: null,
      })
    ).toBe("connected");
  });
});

describe("pillTextFor", () => {
  it("returns user-facing strings per state", () => {
    expect(pillTextFor({ kind: "disconnected" })).toBe("Not connected");
    expect(pillTextFor({ kind: "connecting", lastKnownPort: null })).toBe("Connecting…");
    expect(
      pillTextFor({
        kind: "connected",
        file: { name: "F", key: "k" },
        port: 9500,
        running: null,
      })
    ).toBe("Connected");
  });

  it("includes the op name when running", () => {
    expect(
      pillTextFor({
        kind: "connected",
        file: { name: "F", key: "k" },
        port: 9500,
        running: { name: "lint_styles", paramsPreview: "", startedAt: 0 },
      })
    ).toBe("Running lint_styles");
  });

  it("returns 'Update needed' for mismatch", () => {
    expect(
      pillTextFor({
        kind: "mismatch",
        reason: "x",
        serverVersion: "0.4.3",
        pluginVersion: "0.4.2",
      })
    ).toBe("Update needed");
  });
});

describe("formatElapsed", () => {
  it("shows seconds with one decimal under a minute", () => {
    expect(formatElapsed(500)).toBe("0.5s elapsed");
    expect(formatElapsed(12_345)).toBe("12.3s elapsed");
  });

  it("shows minutes + seconds at or above one minute", () => {
    expect(formatElapsed(60_000)).toBe("1m 0s elapsed");
    expect(formatElapsed(125_000)).toBe("2m 5s elapsed");
  });

  it("handles zero correctly", () => {
    expect(formatElapsed(0)).toBe("0.0s elapsed");
  });
});

function setupDom(): void {
  document.body.innerHTML = `
    <div id="status-pill"><span id="status-text">—</span></div>
    <button id="btn-setup" hidden>⚙ Settings</button>
    <section id="view-disconnected">
      <button id="btn-check">Check again</button>
    </section>
    <section id="view-settings" hidden></section>
    <section id="view-connected" hidden>
      <div id="update-note" hidden></div>
      <span id="file-name">—</span>
      <span id="port-url">—</span>
      <details><summary><span id="ops-count">—</span></summary><div id="ops-list"></div></details>
      <div id="running-block" hidden>
        <span id="run-op">—</span>
        <span id="run-params">—</span>
        <span id="run-elapsed">—</span>
      </div>
      <div id="idle-block"></div>
    </section>
    <section id="view-mismatch" hidden>
      <span id="mismatch-text">—</span>
      <div id="mismatch-reopen"></div>
      <span id="mismatch-step1-label">Update the bridge files</span>
      <code id="mismatch-cmd">npx pluginos install</code>
      <span id="mismatch-step2-label">Re-import the plugin in Figma</span>
      <code id="mismatch-path">~/.pluginos/bridge/manifest.json</code>
      <div id="mismatch-tip" hidden></div>
      <div id="mismatch-already"></div>
      <button id="btn-copy-prompt">Copy prompt for your AI agent</button>
    </section>
  `;
}

describe("renderUI", () => {
  beforeEach(() => setupDom());

  it("shows disconnected view + pill on disconnected state", () => {
    renderUI({ kind: "disconnected" });
    expect(document.getElementById("view-disconnected")!.hidden).toBe(false);
    expect(document.getElementById("view-connected")!.hidden).toBe(true);
    expect(document.getElementById("view-mismatch")!.hidden).toBe(true);
    expect(document.getElementById("status-pill")!.dataset.state).toBe("disconnected");
    expect(document.getElementById("status-text")!.textContent).toBe("Not connected");
  });

  it("shows disconnected view + 'Connecting…' pill on connecting state", () => {
    renderUI({ kind: "connecting", lastKnownPort: 9500 });
    expect(document.getElementById("view-disconnected")!.hidden).toBe(false);
    expect(document.getElementById("status-pill")!.dataset.state).toBe("connecting");
    expect(document.getElementById("status-text")!.textContent).toBe("Connecting…");
  });

  it("disables btn-check and shows 'Checking…' while connecting", () => {
    renderUI({ kind: "connecting", lastKnownPort: null });
    const btn = document.getElementById("btn-check") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe("Checking…");
  });

  it("re-enables btn-check with original label when disconnected", () => {
    renderUI({ kind: "connecting", lastKnownPort: null });
    renderUI({ kind: "disconnected" });
    const btn = document.getElementById("btn-check") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe("Check again");
  });

  it("renders the operations count when provided", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      opsCount: 26,
    });
    expect(document.getElementById("ops-count")!.textContent).toBe("26");
  });

  it("renders the operation names into the disclosure list", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      opsCount: 2,
      opsNames: ["create_frame", "lint_styles"],
    });
    const list = document.getElementById("ops-list")!;
    expect(list.textContent).toContain("create_frame");
    expect(list.textContent).toContain("lint_styles");
  });

  it("clears the disclosure list when names are unknown", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      opsCount: 2,
      opsNames: ["create_frame"],
    });
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
    });
    expect(document.getElementById("ops-list")!.textContent).toBe("");
  });

  it("renders an em dash when the operations count is unknown", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
    });
    expect(document.getElementById("ops-count")!.textContent).toBe("—");
  });

  it("shows the settings toggle only when connected, labeled '⚙ Settings'", () => {
    renderUI({ kind: "disconnected" });
    expect(document.getElementById("btn-setup")!.hidden).toBe(true);

    renderUI({ kind: "connected", file: { name: "F", key: "k" }, port: 9500, running: null });
    const btn = document.getElementById("btn-setup")!;
    expect(btn.hidden).toBe(false);
    expect(btn.textContent).toBe("⚙ Settings");
  });

  it("setupOpen shows Settings (not the install screen) over the connected view", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      setupOpen: true,
    });
    expect(document.getElementById("view-settings")!.hidden).toBe(false);
    expect(document.getElementById("view-disconnected")!.hidden).toBe(true);
    expect(document.getElementById("view-connected")!.hidden).toBe(true);
    expect(document.getElementById("btn-setup")!.textContent).toBe("◀ Done");
  });

  it("closing setup restores the connected view", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      setupOpen: true,
    });
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
      setupOpen: false,
    });
    expect(document.getElementById("view-connected")!.hidden).toBe(false);
    expect(document.getElementById("view-disconnected")!.hidden).toBe(true);
    expect(document.getElementById("view-settings")!.hidden).toBe(true);
    expect(document.getElementById("btn-setup")!.textContent).toBe("⚙ Settings");
  });

  it("shows connected view with idle-block when running is null", () => {
    renderUI({
      kind: "connected",
      file: { name: "MyFile", key: "abc" },
      port: 9500,
      running: null,
    });
    expect(document.getElementById("view-connected")!.hidden).toBe(false);
    expect(document.getElementById("idle-block")!.hidden).toBe(false);
    expect(document.getElementById("running-block")!.hidden).toBe(true);
    expect(document.getElementById("file-name")!.textContent).toBe("MyFile");
    expect(document.getElementById("port-url")!.textContent).toBe("localhost:9500");
  });

  it("shows connected view with running-block when running is set", () => {
    const startedAt = Date.now() - 2500;
    renderUI({
      kind: "connected",
      file: { name: "MyFile", key: "abc" },
      port: 9500,
      running: { name: "execute_figma", paramsPreview: "{ code: ... }", startedAt },
    });
    expect(document.getElementById("running-block")!.hidden).toBe(false);
    expect(document.getElementById("idle-block")!.hidden).toBe(true);
    expect(document.getElementById("run-op")!.textContent).toBe("execute_figma");
    expect(document.getElementById("run-params")!.textContent).toBe("{ code: ... }");
    expect(document.getElementById("run-elapsed")!.textContent).toMatch(/elapsed/);
    expect(document.getElementById("status-text")!.textContent).toBe("Running execute_figma");
  });

  it("shows mismatch view with formatted text", () => {
    renderUI({
      kind: "mismatch",
      reason: "Reinstall the plugin.",
      serverVersion: "0.4.4",
      pluginVersion: "0.4.2",
    });
    expect(document.getElementById("view-mismatch")!.hidden).toBe(false);
    expect(document.getElementById("mismatch-text")!.textContent).toContain("0.4.4");
    expect(document.getElementById("mismatch-text")!.textContent).toContain("0.4.2");
    expect(document.getElementById("mismatch-text")!.textContent).toContain(
      "Reinstall the plugin."
    );
  });

  it("hides running-block defensively when not connected", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: { name: "op", paramsPreview: "", startedAt: Date.now() },
    });
    expect(document.getElementById("running-block")!.hidden).toBe(false);

    renderUI({ kind: "disconnected" });
    expect(document.getElementById("running-block")!.hidden).toBe(true);
  });

  it("regression: disconnect→reconnect cycle does not leak running-block visibility", () => {
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: { name: "op", paramsPreview: "", startedAt: Date.now() },
    });
    renderUI({ kind: "disconnected" });
    renderUI({
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
    });
    expect(document.getElementById("running-block")!.hidden).toBe(true);
    expect(document.getElementById("idle-block")!.hidden).toBe(false);
  });

  it("is idempotent — calling with same state twice yields the same DOM", () => {
    const state: AppState = {
      kind: "connected",
      file: { name: "F", key: "k" },
      port: 9500,
      running: null,
    };
    renderUI(state);
    const firstHtml = document.body.innerHTML;
    renderUI(state);
    expect(document.body.innerHTML).toBe(firstHtml);
  });
});

describe("renderUI mismatch upgrade details", () => {
  beforeEach(() => setupDom());
  const base = {
    kind: "mismatch" as const,
    reason: "r",
    serverVersion: "1.2.3",
    pluginVersion: "1.0.0",
    command: "npx -y pluginos@1.2.3 install",
  };

  it("shows the real manifest path, the Finder tip on darwin, and the agent prompt", () => {
    renderUI({
      ...base,
      manifestPath: "/Users/dimi/.pluginos/bridge/manifest.json",
      platform: "darwin",
    });
    expect(document.getElementById("mismatch-path")!.textContent).toBe(
      "/Users/dimi/.pluginos/bridge/manifest.json"
    );
    const tip = document.getElementById("mismatch-tip")!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain("⌘⇧G");
    expect(document.getElementById("mismatch-already")!.textContent).toBe(
      "Already imported PluginOS Bridge from this folder? Just run it again after step 1."
    );
    expect(document.getElementById("btn-copy-prompt")!.dataset.copyText).toBe(
      'Update the PluginOS Figma bridge: run "npx -y pluginos@1.2.3 install" in a terminal, then tell me to run PluginOS Bridge again in Figma.'
    );
  });

  it("win32: backslash path, no Finder tip", () => {
    renderUI({
      ...base,
      manifestPath: "C:\\Users\\Dimi\\.pluginos\\bridge\\manifest.json",
      platform: "win32",
    });
    expect(document.getElementById("mismatch-path")!.textContent).toBe(
      "C:\\Users\\Dimi\\.pluginos\\bridge\\manifest.json"
    );
    expect(document.getElementById("mismatch-tip")!.hidden).toBe(true);
  });

  it("falls back to today's text when an older daemon sends no path or platform", () => {
    renderUI(base);
    expect(document.getElementById("mismatch-path")!.textContent).toBe(
      "~/.pluginos/bridge/manifest.json"
    );
    expect(document.getElementById("mismatch-tip")!.hidden).toBe(true);
  });
});

describe("ui.html mismatch view", () => {
  const html = readFileSync(join(__dirname, "..", "ui.html"), "utf8");

  it("defaults to the install instructions (no promise before versions are known)", () => {
    expect(html).toContain('id="mismatch-reopen"');
    expect(html.indexOf('id="mismatch-reopen"')).toBeLessThan(html.indexOf('id="mismatch-cmd"'));
    expect(html).not.toContain("update automatically");
    expect(html).toMatch(/id="mismatch-step1-label">Update the bridge files</);
    expect(html).toMatch(/id="mismatch-step2-label">Re-import the plugin in Figma</);
  });

  it("promises automatic updates only when the plugin is older than the server", () => {
    setupDom();
    renderUI({ kind: "mismatch", reason: "r", serverVersion: "1.2.3", pluginVersion: "1.0.0" });
    expect(document.getElementById("mismatch-reopen")!.textContent).toBe(REOPEN_PLUGIN_NOTE);
    expect(REOPEN_PLUGIN_NOTE).toMatch(/close and reopen/i);
    expect(REOPEN_PLUGIN_NOTE).toMatch(/update automatically/i);
    expect(document.getElementById("mismatch-step1-label")!.textContent).toBe(
      "Still showing this? Update the bridge files"
    );
    expect(document.getElementById("mismatch-step2-label")!.textContent).toBe(
      "Not imported from this folder? Import it in Figma"
    );
  });

  for (const [plugin, server] of [
    ["1.3.0", "1.2.3"],
    ["1.2.3", "1.2.3-beta.1"],
    ["—", "1.2.3"],
    ["1.0.0", "unknown"],
  ]) {
    it(`keeps the install instructions when plugin ${plugin} is not older than server ${server}`, () => {
      setupDom();
      renderUI({ kind: "mismatch", reason: "r", serverVersion: server, pluginVersion: plugin });
      expect(document.getElementById("mismatch-reopen")!.textContent).toBe(RUN_INSTALL_NOTE);
      expect(document.getElementById("mismatch-step1-label")!.textContent).toBe(
        "Update the bridge files"
      );
      expect(document.getElementById("mismatch-step2-label")!.textContent).toBe(
        "Re-import the plugin in Figma"
      );
    });
  }

  it("step 1 is the install command; doctor is a secondary hint", () => {
    expect(html).toMatch(/id="mismatch-cmd">npx pluginos install</);
    expect(html).toContain("Something still wrong? Run <code>npx pluginos doctor</code>.");
  });

  it("renderUI puts the pinned install command in step 1", () => {
    setupDom();
    renderUI({
      kind: "mismatch",
      reason: "r",
      serverVersion: "1.2.3",
      pluginVersion: "1.0.0",
      command: "npx -y pluginos@1.2.3 install",
    });
    expect(document.getElementById("mismatch-cmd")!.textContent).toBe(
      "npx -y pluginos@1.2.3 install"
    );
  });
});

describe("renderUI update-ready note", () => {
  beforeEach(() => setupDom());
  const connected = (pluginVersion: string, serverVersion: string): AppState => ({
    kind: "connected",
    file: { name: "F", key: "k" },
    port: 9500,
    running: null,
    pluginVersion,
    serverVersion,
  });
  const note = () => document.getElementById("update-note")!;

  it("shows both versions when the plugin is older than the server", () => {
    renderUI(connected("1.0.0-beta.8", "1.0.0-beta.9"));
    expect(note().hidden).toBe(false);
    expect(note().textContent).toBe(
      "Update ready: close and reopen PluginOS Bridge to use 1.0.0-beta.9 (this is 1.0.0-beta.8). " +
        "Still showing after that? Import manifest.json again from the newest PluginOS download."
    );
    expect(document.getElementById("view-connected")!.hidden).toBe(false);
    expect(document.getElementById("view-mismatch")!.hidden).toBe(true);
    expect(document.getElementById("status-pill")!.dataset.state).toBe("connected");
  });

  it("stays hidden when the versions are equal", () => {
    renderUI(connected("1.0.0-beta.9", "1.0.0-beta.9"));
    expect(note().hidden).toBe(true);
  });

  it("stays hidden when the plugin is newer than the server", () => {
    renderUI(connected("1.0.0", "1.0.0-beta.9"));
    expect(note().hidden).toBe(true);
  });

  for (const [plugin, server] of [
    ["1.0.0", ""],
    ["1.0.0", "unknown"],
    ["—", "1.2.3"],
  ]) {
    it(`stays hidden for non-semver versions (plugin ${plugin || "''"}, server ${server || "''"})`, () => {
      renderUI(connected(plugin, server));
      expect(note().hidden).toBe(true);
    });
  }

  it("stays hidden when the versions are not known", () => {
    renderUI({ kind: "connected", file: { name: "F", key: "k" }, port: 9500, running: null });
    expect(note().hidden).toBe(true);
  });

  it("disappears on disconnect and on reconnect to a matching server", () => {
    renderUI(connected("1.0.0-beta.8", "1.0.0-beta.9"));
    expect(note().hidden).toBe(false);
    renderUI({ kind: "connecting", lastKnownPort: 9500 });
    expect(note().hidden).toBe(true);
    renderUI(connected("1.0.0-beta.8", "1.0.0-beta.9"));
    renderUI({ kind: "disconnected" });
    expect(note().hidden).toBe(true);
    renderUI(connected("1.0.0-beta.9", "1.0.0-beta.9"));
    expect(note().hidden).toBe(true);
  });

  it("a protocol mismatch still shows the mismatch screen, not the note", () => {
    renderUI(connected("1.0.0-beta.8", "1.0.0-beta.9"));
    renderUI({ kind: "mismatch", reason: "r", serverVersion: "2.0.0", pluginVersion: "1.0.0" });
    expect(document.getElementById("view-mismatch")!.hidden).toBe(false);
    expect(document.getElementById("view-connected")!.hidden).toBe(true);
    expect(document.getElementById("status-text")!.textContent).toBe("Update needed");
    expect(document.getElementById("mismatch-text")!.textContent).toBe(
      "Server 2.0.0 doesn't match plugin 1.0.0. r"
    );
    expect(note().hidden).toBe(true);
  });
});

describe("ui.html update-ready note", () => {
  const html = readFileSync(join(__dirname, "..", "ui.html"), "utf8");

  it("sits hidden at the top of the connected view", () => {
    const view = html.indexOf('id="view-connected"');
    const noteAt = html.indexOf('id="update-note"');
    expect(noteAt).toBeGreaterThan(view);
    expect(noteAt).toBeLessThan(html.indexOf('id="file-name"'));
    expect(html).toMatch(/<div id="update-note" class="update-note" role="status" hidden><\/div>/);
  });
});

describe("stalestVersion", () => {
  it("picks code.js's version when it is older than the panel's", () => {
    expect(stalestVersion("1.0.0-beta.9", "1.0.0-beta.8")).toBe("1.0.0-beta.8");
  });
  it("keeps the panel's version when code.js is the same, newer or unknown", () => {
    expect(stalestVersion("1.0.0-beta.8", "1.0.0-beta.8")).toBe("1.0.0-beta.8");
    expect(stalestVersion("1.0.0-beta.8", "1.0.0-beta.9")).toBe("1.0.0-beta.8");
    expect(stalestVersion("1.0.0-beta.8", undefined)).toBe("1.0.0-beta.8");
    expect(stalestVersion("1.0.0-beta.8", "")).toBe("1.0.0-beta.8");
    expect(stalestVersion("1.0.0-beta.8", "garbage")).toBe("1.0.0-beta.8");
  });
});
