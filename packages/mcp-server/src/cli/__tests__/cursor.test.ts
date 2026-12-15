import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeCursorMcpConfig } from "../agents/cursor.js";
import { getPackageVersion } from "../../version.js";

describe("writeCursorMcpConfig", () => {
  let dir: string;
  const savedOverride = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-cursor-test-"));
    delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (savedOverride === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = savedOverride;
  });

  it("pins the entry to the running package version and never @latest", async () => {
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = "9.8.7";
    const path = join(dir, "mcp.json");
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const raw = await readFile(path, "utf-8");
    const written = JSON.parse(raw);
    expect(written.mcpServers.pluginos.args).toEqual(["-y", "pluginos@9.8.7"]);
    expect(raw).not.toContain("@latest");
  });

  it("creates the file when missing, with just the pluginos entry", async () => {
    const path = join(dir, "mcp.json");
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(path, "utf-8"));
    expect(written.mcpServers.pluginos.command).toBe("npx");
    expect(written.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${getPackageVersion()}`]);
  });

  it("preserves other mcpServers entries when adding pluginos", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(
      path,
      JSON.stringify({
        mcpServers: {
          other: { command: "other-server" },
        },
      })
    );
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(path, "utf-8"));
    expect(written.mcpServers.other).toEqual({ command: "other-server" });
    expect(written.mcpServers.pluginos.command).toBe("npx");
  });

  it("overwrites existing pluginos entry", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(
      path,
      JSON.stringify({
        mcpServers: {
          pluginos: { command: "old-command", args: ["old"] },
        },
      })
    );
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(path, "utf-8"));
    expect(written.mcpServers.pluginos.command).toBe("npx");
    expect(written.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${getPackageVersion()}`]);
  });

  it("adds mcpServers key when missing", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(path, JSON.stringify({ otherKey: "value" }));
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(path, "utf-8"));
    expect(written.otherKey).toBe("value");
    expect(written.mcpServers.pluginos).toBeDefined();
  });

  it("refuses to clobber malformed JSON", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(path, "{ not valid json");
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/invalid json/i);
    const after = await readFile(path, "utf-8");
    expect(after).toBe("{ not valid json");
  });

  it("keeps env, disabled and other keys of an existing pluginos entry", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(
      path,
      JSON.stringify({
        mcpServers: {
          pluginos: { command: "npx", args: ["pluginos@0.9.0"], env: { A: "1" }, disabled: true },
        },
      })
    );
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(path, "utf-8"));
    expect(written.mcpServers.pluginos.env).toEqual({ A: "1" });
    expect(written.mcpServers.pluginos.disabled).toBe(true);
    expect(written.mcpServers.pluginos.args).toEqual(["-y", `pluginos@${getPackageVersion()}`]);
  });

  it("refuses an mcpServers that is not an object", async () => {
    const path = join(dir, "mcp.json");
    await writeFile(path, JSON.stringify({ mcpServers: [] }));
    const result = await writeCursorMcpConfig({ configPath: path });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("mcpServers");
    expect(JSON.parse(await readFile(path, "utf-8"))).toEqual({ mcpServers: [] });
  });
});
