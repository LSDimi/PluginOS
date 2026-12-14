import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runSetup,
  detectAgents,
  claudeDesktopConfigPath,
  revealAndCopy,
  type SetupEnv,
} from "../setup.js";
import { bridgeManifestPath } from "../../bridge-paths.js";

const VERSION = "1.2.3";

interface Harness {
  env: Partial<SetupEnv>;
  out: string[];
  asked: string[];
  runs: Array<{ cmd: string; args: string[]; input?: string }>;
}

describe("pluginos setup", () => {
  let home: string;
  let binDir: string;
  const saved = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "pluginos-setup-"));
    binDir = join(home, "bin");
    await mkdir(binDir);
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = VERSION;
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    if (saved === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = saved;
  });

  const cursorConfig = (): string => join(home, ".cursor", "mcp.json");
  const desktopConfig = (): string =>
    join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");

  function harness(
    opts: { isTTY?: boolean; answer?: boolean; platform?: NodeJS.Platform } = {}
  ): Harness {
    const h: Harness = { env: {}, out: [], asked: [], runs: [] };
    h.env = {
      platform: opts.platform ?? "darwin",
      home,
      env: { PATH: binDir },
      isTTY: opts.isTTY ?? false,
      ask: async (q: string) => {
        h.asked.push(q);
        return opts.answer ?? true;
      },
      run: async (cmd: string, args: string[], input?: string) => {
        h.runs.push({ cmd, args, input });
      },
      log: (line: string) => {
        h.out.push(line);
      },
      installBridge: async () => ({ ok: true, action: "installed", version: VERSION }),
    };
    return h;
  }

  async function addCursor(): Promise<void> {
    await mkdir(join(home, ".cursor"), { recursive: true });
  }

  async function addDesktop(content: unknown = {}): Promise<void> {
    await mkdir(join(home, "Library", "Application Support", "Claude"), { recursive: true });
    await writeFile(desktopConfig(), JSON.stringify(content));
  }

  async function addClaudeCode(): Promise<void> {
    const p = join(binDir, "claude");
    await writeFile(p, "#!/bin/sh\n");
    await chmod(p, 0o755);
  }

  describe("agent detection", () => {
    it("finds nothing on a clean machine", () => {
      expect(detectAgents({ platform: "darwin", home, env: { PATH: binDir } })).toEqual([]);
    });

    it("finds Cursor, Claude Desktop and Claude Code", async () => {
      await addCursor();
      await addDesktop();
      await addClaudeCode();
      const ids = detectAgents({ platform: "darwin", home, env: { PATH: binDir } }).map(
        (a) => a.id
      );
      expect(ids).toEqual(["cursor", "claude-desktop", "claude-code"]);
    });

    it("needs the Claude Desktop config file, not just the folder", async () => {
      await mkdir(join(home, "Library", "Application Support", "Claude"), { recursive: true });
      expect(detectAgents({ platform: "darwin", home, env: { PATH: binDir } })).toEqual([]);
    });

    it("resolves the Claude Desktop config per platform", () => {
      expect(claudeDesktopConfigPath("darwin", "/Users/a", {})).toBe(
        "/Users/a/Library/Application Support/Claude/claude_desktop_config.json"
      );
      expect(
        claudeDesktopConfigPath("win32", "C:\\Users\\a", {
          APPDATA: "C:\\Users\\a\\AppData\\Roaming",
        })
      ).toBe("C:\\Users\\a\\AppData\\Roaming\\Claude\\claude_desktop_config.json");
      expect(claudeDesktopConfigPath("linux", "/home/a", {})).toBeNull();
    });
  });

  describe("bridge files", () => {
    it("installs the bridge first and fails when that fails", async () => {
      const h = harness();
      h.env.installBridge = async () => ({ ok: false, error: "missing source file: code.js" });
      expect(await runSetup([], h.env)).toBe(1);
      expect(h.out.join("\n")).toContain("missing source file");
      expect(h.runs).toEqual([]);
    });
  });

  describe("agent configs", () => {
    it("with --yes writes Cursor and Claude Desktop, keeping their other servers", async () => {
      await addCursor();
      await writeFile(
        cursorConfig(),
        JSON.stringify({ mcpServers: { other: { command: "x" } }, theme: "dark" })
      );
      await addDesktop({ mcpServers: { github: { command: "gh" } }, globalShortcut: "Cmd+K" });
      const h = harness({ isTTY: false });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      expect(h.asked).toEqual([]);

      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.other).toEqual({ command: "x" });
      expect(cursor.theme).toBe("dark");
      expect(cursor.mcpServers.pluginos).toEqual({
        command: "npx",
        args: ["-y", `pluginos@${VERSION}`],
      });

      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers.github).toEqual({ command: "gh" });
      expect(desktop.globalShortcut).toBe("Cmd+K");
      expect(desktop.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${VERSION}`]);
    });

    it("on a TTY asks per agent and writes on yes", async () => {
      await addCursor();
      await addDesktop();
      const h = harness({ isTTY: true, answer: true });
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.asked).toEqual([
        "Add PluginOS to Cursor? [Y/n]",
        "Add PluginOS to Claude Desktop? [Y/n]",
      ]);
      expect(existsSync(cursorConfig())).toBe(true);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers.pluginos).toBeDefined();
    });

    it("on a TTY writes nothing when the answer is no", async () => {
      await addCursor();
      await addDesktop();
      const h = harness({ isTTY: true, answer: false });
      expect(await runSetup([], h.env)).toBe(0);
      expect(existsSync(cursorConfig())).toBe(false);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers).toBeUndefined();
    });

    it("without a TTY and without --yes only says what it would do", async () => {
      await addCursor();
      await addDesktop();
      const h = harness({ isTTY: false });
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.asked).toEqual([]);
      expect(existsSync(cursorConfig())).toBe(false);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers).toBeUndefined();
      const text = h.out.join("\n");
      expect(text).toContain("Would add PluginOS to Cursor");
      expect(text).toContain("--yes");
    });

    it("leaves an entry pinned to this version alone", async () => {
      await addCursor();
      const entry = { command: "npx", args: ["-y", `pluginos@${VERSION}`] };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const before = await readFile(cursorConfig(), "utf-8");
      const h = harness({ isTTY: true });
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.asked).toEqual([]);
      expect(await readFile(cursorConfig(), "utf-8")).toBe(before);
      expect(h.out.join("\n")).toContain("Cursor already has PluginOS");
    });

    it("leaves a custom (non-npx) entry alone", async () => {
      await addCursor();
      const entry = { command: "node", args: ["/dev/pluginos/bin/pluginos.js"] };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const h = harness({ isTTY: true });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos).toEqual(entry);
    });

    it("offers to update an entry pinned to another version", async () => {
      await addCursor();
      await writeFile(
        cursorConfig(),
        JSON.stringify({
          mcpServers: { pluginos: { command: "npx", args: ["-y", "pluginos@1.0.0"] } },
        })
      );
      const h = harness({ isTTY: true, answer: true });
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.asked).toEqual([`Update PluginOS in Cursor to ${VERSION}? [Y/n]`]);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${VERSION}`]);
    });

    it("reports invalid JSON without touching the file and exits non-zero", async () => {
      await addCursor();
      await writeFile(cursorConfig(), "{ not json");
      const h = harness({ isTTY: false });
      expect(await runSetup(["--yes"], h.env)).toBe(1);
      expect(await readFile(cursorConfig(), "utf-8")).toBe("{ not json");
      expect(h.out.join("\n")).toContain("invalid JSON");
    });

    it("prints the /plugin commands for Claude Code and writes nothing", async () => {
      await addClaudeCode();
      const h = harness({ isTTY: true });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      expect(h.asked).toEqual([]);
      const text = h.out.join("\n");
      expect(text).toContain("/plugin marketplace add LSDimi/pluginos");
      expect(text).toContain("/plugin install pluginos");
      expect(existsSync(join(home, ".claude"))).toBe(false);
    });

    it("says what to do when no agent is found", async () => {
      const h = harness();
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.out.join("\n")).toContain("No supported agent found");
    });
  });

  describe("Figma step", () => {
    it("on macOS reveals the manifest in Finder and copies its path", async () => {
      const h = harness({ platform: "darwin" });
      expect(await runSetup([], h.env)).toBe(0);
      const manifest = bridgeManifestPath(home, "darwin");
      expect(h.runs).toEqual([
        { cmd: "open", args: ["-R", manifest], input: undefined },
        { cmd: "pbcopy", args: [], input: manifest },
      ]);
      const text = h.out.join("\n");
      expect(text).toContain("Plugins → Development → Import plugin from manifest…");
      expect(text).toContain("⌘⇧G");
      expect(text).toContain("already copied");
      expect(text).toContain("You only import once; updates arrive on their own.");
      expect(text).toContain("Check it: npx pluginos doctor");
    });

    it("on Windows selects the manifest in Explorer and copies with clip", async () => {
      const runs: Array<{ cmd: string; args: string[]; input?: string }> = [];
      const r = await revealAndCopy(
        "C:\\Users\\a\\.pluginos\\bridge\\manifest.json",
        "win32",
        async (cmd, args, input) => {
          runs.push({ cmd, args, input });
        }
      );
      expect(r).toEqual({ revealed: true, copied: true });
      expect(runs).toEqual([
        {
          cmd: "explorer",
          args: ["/select,C:\\Users\\a\\.pluginos\\bridge\\manifest.json"],
          input: undefined,
        },
        { cmd: "clip", args: [], input: "C:\\Users\\a\\.pluginos\\bridge\\manifest.json" },
      ]);
    });

    it("elsewhere only prints the path", async () => {
      const h = harness({ platform: "linux" });
      expect(await runSetup([], h.env)).toBe(0);
      expect(h.runs).toEqual([]);
      expect(h.out.join("\n")).toContain(bridgeManifestPath(home, "linux"));
    });

    it("never fails setup when reveal or clipboard fail", async () => {
      const h = harness({ platform: "darwin" });
      h.env.run = async () => {
        throw new Error("spawn open ENOENT");
      };
      expect(await runSetup([], h.env)).toBe(0);
      const text = h.out.join("\n");
      expect(text).toContain(bridgeManifestPath(home, "darwin"));
      expect(text).not.toContain("already copied");
    });

    it("revealAndCopy reports each failure separately", async () => {
      const r = await revealAndCopy("/x/manifest.json", "darwin", async (cmd) => {
        if (cmd === "pbcopy") throw new Error("no clipboard");
      });
      expect(r).toEqual({ revealed: true, copied: false });
    });
  });

  it("uses the real console by default (no injected log)", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const h = harness({ platform: "linux" });
    delete h.env.log;
    expect(await runSetup([], h.env)).toBe(0);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
