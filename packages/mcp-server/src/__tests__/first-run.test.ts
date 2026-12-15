import { describe, it, expect, afterEach, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import type { Diagnosis } from "../diagnose/scan.js";
import WebSocket from "ws";
import {
  FirstRun,
  installFirstRun,
  noPluginText,
  GENERIC_NO_PLUGIN_TEXT,
  type FirstRunEnv,
  type FirstRunMarker,
} from "../first-run.js";
import { resolveTarget } from "../targeting.js";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import type { Session } from "../sessions/session-registry.js";

/** An in-memory machine: which files exist, the marker, and every reveal. */
function fakeEnv(
  opts: {
    platform?: NodeJS.Platform;
    manifest?: boolean;
    marker?: FirstRunMarker | null;
  } = {}
) {
  const store = { marker: opts.marker ?? null };
  const reveals: string[] = [];
  const env: FirstRunEnv = {
    platform: opts.platform ?? "darwin",
    manifestPath: "/Users/x/.pluginos/bridge/manifest.json",
    manifestExists: () => opts.manifest ?? false,
    readMarker: () => store.marker,
    writeMarker: (m) => {
      store.marker = m;
    },
    reveal: (p) => {
      reveals.push(p);
    },
  };
  return { env, store, reveals };
}

afterEach(() => installFirstRun(null));

describe("first run: what to do when no plugin is connected", () => {
  it("plugin files not installed: says to run setup, then import, and reveals nothing", () => {
    const { env, reveals } = fakeEnv({ manifest: false });
    const fr = new FirstRun(env);
    expect(fr.stage()).toBe("no_bridge_files");
    const text = fr.noPluginText();
    expect(text).toContain("No plugin connected");
    expect(text).toContain("npx pluginos setup");
    expect(text).toContain("Import plugin from manifest");
    expect(text).not.toContain("Figma Community");
    expect(reveals).toEqual([]);
  });

  it("files installed, never connected: import steps, Finder reveal once, remembered", () => {
    const { env, store, reveals } = fakeEnv({ manifest: true });
    const fr = new FirstRun(env);
    expect(fr.stage()).toBe("never_connected");
    const first = fr.noPluginText();
    expect(first).toContain("Plugins → Development → Import plugin from manifest…");
    expect(first).toContain("~/.pluginos/bridge/manifest.json");
    expect(first).toContain("⌘⇧G");
    expect(first).toContain("Finder");
    expect(first).toContain("Plugins → Development → PluginOS Bridge");
    expect(reveals).toEqual([env.manifestPath]);
    expect(store.marker?.revealedAt).toEqual(expect.any(String));

    const second = fr.noPluginText();
    expect(reveals).toHaveLength(1);
    expect(second).not.toContain("Finder now shows");
    expect(second).toContain("Import plugin from manifest");

    // A new daemon on the same machine does not reveal again.
    const again = new FirstRun(env);
    again.noPluginText();
    expect(reveals).toHaveLength(1);
  });

  it("connected before: says to run the plugin, not to import it", () => {
    const { env, reveals } = fakeEnv({
      manifest: true,
      marker: { pluginConnectedAt: "2026-12-14T10:00:00.000Z" },
    });
    const fr = new FirstRun(env);
    expect(fr.stage()).toBe("connected_before");
    const text = fr.noPluginText();
    expect(text).toContain("No plugin connected");
    expect(text).toContain("PluginOS Bridge");
    expect(text).toContain("wait_for_reconnect");
    expect(text).not.toContain("Import plugin from manifest");
    expect(reveals).toEqual([]);
  });

  it("a plugin imported from elsewhere that connected counts, even without the bridge folder", () => {
    const { env } = fakeEnv({
      manifest: false,
      marker: { pluginConnectedAt: "2026-12-14T10:00:00.000Z" },
    });
    expect(new FirstRun(env).stage()).toBe("connected_before");
  });

  it("markConnected records the first connection once and keeps revealedAt", () => {
    const { env, store } = fakeEnv({ manifest: true, marker: { revealedAt: "r" } });
    const fr = new FirstRun(env);
    fr.markConnected();
    const at = store.marker?.pluginConnectedAt;
    expect(at).toEqual(expect.any(String));
    expect(store.marker?.revealedAt).toBe("r");
    let writes = 0;
    env.writeMarker = () => {
      writes++;
    };
    fr.markConnected();
    expect(writes).toBe(0);
    expect(fr.stage()).toBe("connected_before");
  });

  it("Windows: File Explorer and no ⌘⇧G", () => {
    const { env, reveals } = fakeEnv({ platform: "win32", manifest: true });
    env.manifestPath = "C:\\Users\\x\\.pluginos\\bridge\\manifest.json";
    const text = new FirstRun(env).noPluginText();
    expect(text).toContain("File Explorer");
    expect(text).toContain("%USERPROFILE%\\.pluginos\\bridge\\manifest.json");
    expect(text).not.toContain("⌘⇧G");
    expect(reveals).toHaveLength(1);
  });

  it("Linux: no reveal and no file-manager sentence", () => {
    const { env, reveals } = fakeEnv({ platform: "linux", manifest: true });
    const text = new FirstRun(env).noPluginText();
    expect(reveals).toEqual([]);
    expect(text).not.toContain("Finder");
    expect(text).not.toContain("File Explorer");
  });

  it("with revealing turned off: no Finder sentence and nothing remembered", () => {
    const { env, store } = fakeEnv({ manifest: true });
    env.reveal = undefined;
    const text = new FirstRun(env).noPluginText();
    expect(text).not.toContain("Finder now shows");
    expect(text).toContain("Import plugin from manifest");
    expect(store.marker?.revealedAt).toBeUndefined();
  });

  it("never shows the real home folder", () => {
    const { env } = fakeEnv({ manifest: true });
    expect(new FirstRun(env).noPluginText()).not.toContain("/Users/x");
  });

  it("a reveal that throws is ignored and still remembered", () => {
    const { env, store } = fakeEnv({ manifest: true });
    env.reveal = () => {
      throw new Error("no open");
    };
    expect(() => new FirstRun(env).noPluginText()).not.toThrow();
    expect(store.marker?.revealedAt).toEqual(expect.any(String));
  });
});

describe("first run wiring", () => {
  const session = (): Session =>
    ({ id: "s", label: "Test", targetFileId: null, targetFileName: null }) as unknown as Session;

  it("without an installed first run, the generic text is correct for 1.0", () => {
    expect(noPluginText()).toBe(GENERIC_NO_PLUGIN_TEXT);
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("No plugin connected");
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("Plugins → Development → PluginOS Bridge");
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("npx pluginos setup");
    expect(GENERIC_NO_PLUGIN_TEXT).not.toContain("Figma Community");
  });

  it("resolveTarget with no files returns the installed first-run text", () => {
    const { env } = fakeEnv({ manifest: false });
    installFirstRun(new FirstRun(env));
    const r = resolveTarget([], undefined, session(), "read") as { error: string };
    expect(r.error).toContain("npx pluginos setup");
    expect(r.error).toContain("not installed on this computer yet");
  });

  it("a plugin connecting to the bridge marks the first connection", async () => {
    const { env, store } = fakeEnv({ manifest: true });
    installFirstRun(new FirstRun(env));
    const bridge = new WebSocketPluginBridge({ portRange: [9791, 9791] });
    const port = await bridge.start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((r, j) => {
      ws.on("open", () => r());
      ws.on("error", j);
    });
    ws.send(
      JSON.stringify({
        type: "status",
        fileId: "syn_a",
        fileName: "A",
        currentPage: "Page 1",
        editorType: "figma",
        visibility: "visible",
        lastUserActivityAt: 1,
      })
    );
    const end = Date.now() + 2000;
    while (!store.marker?.pluginConnectedAt && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 10));
    }
    ws.close();
    await bridge.close();
    expect(store.marker?.pluginConnectedAt).toEqual(expect.any(String));
  });
});

describe("get_status with no plugin connected", () => {
  async function status(diagnose: () => Promise<Diagnosis>) {
    const bridge = {
      sendAndWait: vi.fn(),
      getStatus: vi.fn().mockReturnValue({ connected: false }),
      listFiles: vi.fn().mockReturnValue([]),
      isConnected: vi.fn(() => false),
    } as unknown as IPluginBridge;
    const registry = new SessionRegistry();
    const server = createPluginOSServer(bridge, registry.create("t"), registry, { diagnose });
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(c);
    const r = (await client.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    return JSON.parse(r.content[0].text);
  }
  const clean: Diagnosis = { daemon: null, legacyServers: [], processes: [], advice: [] };
  const installed = () => new FirstRun(fakeEnv({ manifest: true }).env);

  it("gives the first-run next step as the _hint", async () => {
    installFirstRun(installed());
    const p = await status(async () => clean);
    expect(p.connected).toBe(false);
    expect(p._hint).toContain("Import plugin from manifest");
  });

  it("leaves it out when an old server holds the plugin (the diagnosis says what to do)", async () => {
    installFirstRun(installed());
    const p = await status(async () => ({
      ...clean,
      legacyServers: [{ port: 9500, serverVersion: "0.5.0", pluginConnected: true }],
      advice: ["Run: npx pluginos doctor"],
    }));
    expect(p._hint).toBeUndefined();
  });
});

describe("first start of the one-file installer (.mcpb)", () => {
  function withInstall(opts: { manifest: boolean; ok?: boolean; platform?: NodeJS.Platform }) {
    const state = { manifest: opts.manifest, installs: 0 };
    const base = fakeEnv({ platform: opts.platform });
    const env: FirstRunEnv = {
      ...base.env,
      manifestExists: () => state.manifest,
      installBridge: async () => {
        state.installs++;
        if (opts.ok === false) return false;
        state.manifest = true;
        return true;
      },
    };
    return { env, state, reveals: base.reveals, store: base.store };
  }

  it("no Figma plugin files: installs them and shows manifest.json once", async () => {
    const { env, state, reveals, store } = withInstall({ manifest: false });
    const fr = new FirstRun(env);
    expect(await fr.installOnFirstStart()).toBe("installed");
    expect(state.installs).toBe(1);
    expect(reveals).toEqual(["/Users/x/.pluginos/bridge/manifest.json"]);
    expect(store.marker?.revealedAt).toBeTruthy();
    expect(fr.stage()).toBe("never_connected");
    // A later "No plugin connected" does not open Finder a second time.
    fr.noPluginText();
    expect(reveals).toHaveLength(1);
  });

  it("files already there: installs nothing, reveals nothing", async () => {
    const { env, state, reveals } = withInstall({ manifest: true });
    expect(await new FirstRun(env).installOnFirstStart()).toBe("present");
    expect(state.installs).toBe(0);
    expect(reveals).toEqual([]);
  });

  it("install fails: says so, reveals nothing, guidance falls back to setup", async () => {
    const { env, reveals } = withInstall({ manifest: false, ok: false });
    const fr = new FirstRun(env);
    expect(await fr.installOnFirstStart()).toBe("failed");
    expect(reveals).toEqual([]);
    expect(fr.noPluginText()).toContain("pluginos setup");
  });

  it("no installer wired (npx, tests): skipped", async () => {
    const { env } = fakeEnv({ manifest: false });
    expect(await new FirstRun(env).installOnFirstStart()).toBe("skipped");
  });
});

describe("first run: the Figma import tip", () => {
  it("macOS leads with dragging manifest.json from Finder into Figma's file window", () => {
    const { env } = fakeEnv({ manifest: true });
    const text = new FirstRun(env).noPluginText();
    expect(text).toContain("drag manifest.json from Finder into the file window");
    expect(text).toContain("⌘⇧G");
  });
});
