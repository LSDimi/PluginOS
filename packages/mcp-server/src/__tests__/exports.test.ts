import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { exportsDir, writeExport, sanitizeExportName } from "../exports.js";
import { createPluginOSServer, withFile } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pluginos-exports-"));
  vi.stubEnv("PLUGINOS_STATE_DIR", dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const THREE = Buffer.from([1, 2, 3]).toString("base64");

describe("writeExport", () => {
  it("writes inside exportsDir() with no path from the name", () => {
    expect(exportsDir()).toBe(join(dir, "v1", "exports"));
    const out = writeExport({ data: THREE, mimeType: "video/mp4", name: "../../evil.mp4" });
    expect(dirname(out.path)).toBe(exportsDir());
    expect(basename(out.path)).not.toContain("/");
    expect(basename(out.path)).toMatch(/^\d{8}-\d{6}-[A-Za-z0-9._ -]+$/);
    expect(basename(out.path)).toMatch(/evil\.mp4$/);
    expect(out).toMatchObject({ bytes: 3, mimeType: "video/mp4" });
    expect([...readFileSync(out.path)]).toEqual([1, 2, 3]);
  });

  it("keeps both files when the same name is written twice", () => {
    const a = writeExport({ data: THREE, mimeType: "image/gif", name: "Hero.gif" });
    const b = writeExport({ data: THREE, mimeType: "image/gif", name: "Hero.gif" });
    expect(a.path).not.toBe(b.path);
    expect(readdirSync(exportsDir())).toHaveLength(2);
  });

  it("sanitizes names: allowed set, no leading dot, max 80 chars", () => {
    expect(sanitizeExportName("a/b\\c:d*.mp4")).toBe("a_b_c_d_.mp4");
    expect(sanitizeExportName(".hidden")).not.toMatch(/^\./);
    expect(sanitizeExportName("...")).not.toMatch(/^\./);
    expect(sanitizeExportName("x".repeat(200)).length).toBeLessThanOrEqual(80);
    expect(sanitizeExportName("")).toBe("export");
  });
});

function bridge(result: Record<string, unknown>): IPluginBridge {
  return {
    sendAndWait: vi
      .fn<IPluginBridge["sendAndWait"]>()
      .mockResolvedValue({ id: "t", type: "result", success: true, result } as never),
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: true,
      fileId: "f1",
      fileName: "File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue([
      {
        fileId: "f1",
        fileName: "File",
        currentPage: "Page 1",
        editorType: "figma",
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
        features: ["safe-writes", "progress"],
      },
    ]),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(true),
  };
}

describe("sendOperation with a _file result", () => {
  it("writes the file and returns file.path without the base64", async () => {
    const data = Buffer.alloc(100_000, 7).toString("base64");
    const registry = new SessionRegistry();
    const server = createPluginOSServer(
      bridge({
        node_id: "1:1",
        format: "mp4",
        _file: { data, mimeType: "video/mp4", name: "Hero.mp4" },
      }),
      registry.create("test"),
      registry
    );
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(c);
    const res = (await client.callTool({
      name: "run_operation",
      arguments: { name: "export_motion", params: { node_id: "1:1" } },
    })) as any;
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc._file).toBeUndefined();
    expect(sc.file).toMatchObject({ bytes: 100_000, mimeType: "video/mp4" });
    expect(dirname(sc.file.path)).toBe(exportsDir());
    expect(readFileSync(sc.file.path).length).toBe(100_000);
    expect(JSON.stringify(res)).not.toContain(data.slice(0, 64));
  });

  it("withFile drops a malformed _file and reports an error code", () => {
    const out = withFile({ a: 1, _file: { data: 5, mimeType: "video/mp4", name: "x" } });
    expect(out._file).toBeUndefined();
    expect(out.a).toBe(1);
    expect(out.error).toBe("export_failed");
    expect(typeof out._hint).toBe("string");
  });

  it("withFile leaves results without _file untouched", () => {
    expect(withFile({ a: 1 })).toEqual({ a: 1 });
  });
});
