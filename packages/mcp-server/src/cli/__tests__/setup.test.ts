import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runSetup,
  detectAgents,
  claudeDesktopConfigPath,
  claudeDesktopAppPaths,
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

  const sysApps = (): string => join(home, "SystemApplications");
  const desktopDir = (): string => join(home, "Library", "Application Support", "Claude");
  const det = (): Parameters<typeof detectAgents>[0] => ({
    platform: "darwin",
    home,
    env: { PATH: binDir },
    applicationsDir: sysApps(),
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
      execPath: "/usr/local/bin/node",
      applicationsDir: sysApps(),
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
      expect(detectAgents(det())).toEqual([]);
    });

    it("finds Cursor, Claude Desktop and Claude Code", async () => {
      await addCursor();
      await addDesktop();
      await addClaudeCode();
      const ids = detectAgents(det()).map((a) => a.id);
      expect(ids).toEqual(["cursor", "claude-desktop", "claude-code"]);
    });

    it("needs the Claude Desktop config file, not just the folder", async () => {
      await mkdir(join(home, "Library", "Application Support", "Claude"), { recursive: true });
      expect(detectAgents(det())).toEqual([]);
    });

    it("finds the Claude Desktop app before its config file exists", async () => {
      await mkdir(join(sysApps(), "Claude.app"), { recursive: true });
      expect(detectAgents(det()).map((a) => a.id)).toEqual(["claude-desktop"]);
    });

    it("finds Claude Desktop in ~/Applications too", async () => {
      await mkdir(join(home, "Applications", "Claude.app"), { recursive: true });
      expect(detectAgents(det()).map((a) => a.id)).toEqual(["claude-desktop"]);
    });

    it("looks for the Claude Desktop app per platform", () => {
      expect(claudeDesktopAppPaths("darwin", "/Users/a", {}, "/Applications")).toEqual([
        "/Applications/Claude.app",
        "/Users/a/Applications/Claude.app",
      ]);
      expect(
        claudeDesktopAppPaths(
          "win32",
          "C:\\Users\\a",
          { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" },
          ""
        )
      ).toEqual(["C:\\Users\\a\\AppData\\Local\\AnthropicClaude"]);
      expect(claudeDesktopAppPaths("linux", "/home/a", {}, "/Applications")).toEqual([]);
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

    it("creates the Claude Desktop config when only the app is installed", async () => {
      await mkdir(join(sysApps(), "Claude.app"), { recursive: true });
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${VERSION}`]);
    });

    it("skips Claude Desktop when the PluginOS extension is installed", async () => {
      await addDesktop({ mcpServers: {} });
      const ext = join(desktopDir(), "Claude Extensions", "local.dxt.dimitrios-arapis.pluginos");
      await mkdir(ext, { recursive: true });
      await writeFile(
        join(ext, "manifest.json"),
        JSON.stringify({ name: "pluginos", version: "1.0.0" })
      );
      const h = harness({ isTTY: true });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      expect(h.asked).toEqual([]);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers.pluginos).toBeUndefined();
      expect(h.out.join("\n")).toContain("extension");
    });

    it("finds the extension by its manifest name when the folder name differs", async () => {
      await addDesktop({});
      const ext = join(desktopDir(), "Claude Extensions", "ant.dir.abc123");
      await mkdir(ext, { recursive: true });
      await writeFile(join(ext, "manifest.json"), JSON.stringify({ name: "PluginOS" }));
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const desktop = JSON.parse(await readFile(desktopConfig(), "utf-8"));
      expect(desktop.mcpServers).toBeUndefined();
    });

    it("keeps env, disabled and other keys when updating, changing only the spec", async () => {
      await addCursor();
      const entry = {
        command: "npx",
        args: ["-y", "pluginos@1.0.0", "--flag"],
        env: { FOO: "1" },
        disabled: false,
        timeout: 30,
      };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos).toEqual({
        ...entry,
        args: ["-y", `pluginos@${VERSION}`, "--flag"],
      });
    });

    it("updates the spec inside a cmd /c wrapper without breaking it", async () => {
      await addCursor();
      const entry = { command: "cmd", args: ["/c", "npx", "-y", "pluginos@1.0.0"] };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos).toEqual({
        command: "cmd",
        args: ["/c", "npx", "-y", `pluginos@${VERSION}`],
      });
    });

    it("leaves an unrecognised wrapper alone and says what to change", async () => {
      await addCursor();
      const entry = { command: "cmd", args: ["/c", "npx -y pluginos@1.0.0"] };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos).toEqual(entry);
      const text = h.out.join("\n");
      expect(text).toContain("pluginos@1.0.0");
      expect(text).toContain(`pluginos@${VERSION}`);
    });

    it("never offers to move an entry to a lower version", async () => {
      await addCursor();
      const entry = { command: "npx", args: ["-y", "pluginos@2.0.0"] };
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
      const h = harness({ isTTY: true });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      expect(h.asked).toEqual([]);
      const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
      expect(cursor.mcpServers.pluginos).toEqual(entry);
      expect(h.out.join("\n")).toContain("pluginos@2.0.0");
    });

    for (const spec of ["pluginos@latest", "pluginos@next", "pluginos"]) {
      it(`leaves ${spec} alone and reports it`, async () => {
        await addCursor();
        const entry = { command: "npx", args: ["-y", spec] };
        await writeFile(cursorConfig(), JSON.stringify({ mcpServers: { pluginos: entry } }));
        const h = harness({ isTTY: true });
        expect(await runSetup(["--yes"], h.env)).toBe(0);
        expect(h.asked).toEqual([]);
        const cursor = JSON.parse(await readFile(cursorConfig(), "utf-8"));
        expect(cursor.mcpServers.pluginos).toEqual(entry);
        expect(h.out.join("\n")).toContain(spec);
      });
    }

    it("refuses an array mcpServers instead of claiming success", async () => {
      await addCursor();
      await writeFile(cursorConfig(), JSON.stringify({ mcpServers: [] }));
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(1);
      const text = h.out.join("\n");
      expect(text).toContain("mcpServers");
      expect(text).not.toContain("✓ Added");
      expect(JSON.parse(await readFile(cursorConfig(), "utf-8"))).toEqual({ mcpServers: [] });
    });

    it("prints a hand-edit snippet for a config with comments", async () => {
      await addCursor();
      const raw = '{\n  // my servers\n  "mcpServers": {}\n}\n';
      await writeFile(cursorConfig(), raw);
      const h = harness();
      expect(await runSetup(["--yes"], h.env)).toBe(1);
      expect(await readFile(cursorConfig(), "utf-8")).toBe(raw);
      const text = h.out.join("\n");
      expect(text).toContain("comments aren't supported in this file; add the entry by hand:");
      expect(text).toContain(`"pluginos@${VERSION}"`);
    });

    it("writes an absolute npx and PATH for a version-manager node (GUI apps lack shell PATH)", async () => {
      const nodeBin = join(home, ".nvm", "versions", "node", "v22.1.0", "bin");
      await mkdir(nodeBin, { recursive: true });
      await writeFile(join(nodeBin, "npx"), "#!/bin/sh\n");
      await addCursor();
      await addDesktop({});
      const h = harness();
      h.env.execPath = join(nodeBin, "node");
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      for (const file of [desktopConfig(), cursorConfig()]) {
        const entry = JSON.parse(await readFile(file, "utf-8")).mcpServers.pluginos;
        expect(entry.command).toBe(join(nodeBin, "npx"));
        expect(entry.args).toEqual(["-y", `pluginos@${VERSION}`]);
        expect(entry.env.PATH.split(":")[0]).toBe(nodeBin);
        expect(entry.env.PATH).toContain("/usr/bin");
      }
    });

    it("keeps plain npx for a node in /opt/homebrew/bin", async () => {
      await addCursor();
      const h = harness();
      h.env.execPath = "/opt/homebrew/bin/node";
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const entry = JSON.parse(await readFile(cursorConfig(), "utf-8")).mcpServers.pluginos;
      expect(entry).toEqual({ command: "npx", args: ["-y", `pluginos@${VERSION}`] });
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

  describe("next steps at the end", () => {
    it("starts with restarting the app it just configured, then Figma, then asking", async () => {
      await addCursor();
      const h = harness({ platform: "darwin" });
      expect(await runSetup(["--yes"], h.env)).toBe(0);
      const text = h.out.join("\n");
      const tail = text.slice(text.indexOf("Next steps"));
      expect(tail).toContain("1. Quit Cursor completely and open it again");
      expect(tail).toContain("2. In Figma desktop");
      expect(tail).toContain("drag manifest.json from the Finder window into Figma's file window");
      expect(tail).toContain("3. Run Plugins → Development → PluginOS Bridge");
      expect(tail).toContain("4. Ask your AI app");
      expect(tail).toContain('choose "Always allow"');
      expect(tail.indexOf("Quit Cursor")).toBeLessThan(tail.indexOf("In Figma desktop"));
    });

    it("no app configured: no restart step, Figma comes first", async () => {
      const h = harness({ platform: "darwin" });
      expect(await runSetup([], h.env)).toBe(0);
      const tail = h.out.join("\n").slice(h.out.join("\n").indexOf("Next steps"));
      expect(tail).not.toContain("Quit");
      expect(tail).toContain("1. In Figma desktop");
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

    it("on Windows opens Explorer with a verbatim, quoted path and copies with clip", async () => {
      const path = "C:\\Users\\Ann Lee\\.pluginos\\bridge\\manifest.json";
      const runs: unknown[] = [];
      const r = await revealAndCopy(path, "win32", async (cmd, args, input, opts) => {
        runs.push({ cmd, args, input, opts });
      });
      expect(r).toEqual({ revealed: true, copied: true });
      expect(runs).toEqual([
        {
          cmd: "explorer.exe",
          args: [`/select,"${path}"`],
          input: undefined,
          opts: { verbatim: true },
        },
        { cmd: "clip", args: [], input: path, opts: undefined },
      ]);
    });

    it("on Windows says it opened the folder only when Explorer started", async () => {
      const ok = harness({ platform: "win32" });
      expect(await runSetup([], ok.env)).toBe(0);
      expect(ok.out.join("\n")).toContain("Opened the folder");
      expect(ok.out.join("\n")).not.toMatch(/select/i);

      const bad = harness({ platform: "win32" });
      bad.env.run = async () => {
        throw new Error("spawn explorer.exe ENOENT");
      };
      expect(await runSetup([], bad.env)).toBe(0);
      expect(bad.out.join("\n")).not.toContain("Opened the folder");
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
