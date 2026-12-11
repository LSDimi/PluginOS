import { describe, it, expect, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

function bridge(result: Record<string, unknown>): IPluginBridge {
  return {
    sendAndWait: vi
      .fn<IPluginBridge["sendAndWait"]>()
      .mockResolvedValue({ id: "t", type: "result", success: true, result } as never),
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: true,
      fileId: "mock-file",
      fileName: "Mock File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue([
      {
        fileId: "mock-file",
        fileName: "Mock File",
        currentPage: "Page 1",
        editorType: "figma",
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
      },
    ]),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(true),
  };
}

async function call(result: Record<string, unknown>) {
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge(result), registry.create("test"), registry);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return (await client.callTool({
    name: "run_operation",
    arguments: { name: "screenshot", params: { node_id: "1:1" } },
  })) as any;
}

describe("run_operation screenshot result", () => {
  it("puts the image first and strips _image from structuredContent and text", async () => {
    const data = "A".repeat(200_000);
    const res = await call({
      node_id: "1:1",
      name: "Hero",
      width: 10,
      height: 10,
      bytes: 3,
      _image: { data, mimeType: "image/png" },
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0]).toEqual({ type: "image", data, mimeType: "image/png" });
    expect(res.content[1].type).toBe("text");
    expect(res.content[1].text).not.toContain("_image");
    expect(res.structuredContent).toMatchObject({ node_id: "1:1", name: "Hero" });
    expect(res.structuredContent._image).toBeUndefined();
  });
});

describe("withWarning on an image result", () => {
  it("puts _warning into the first text item and structuredContent, never the image", async () => {
    const { withImage, withWarning } = await import("../server.js");
    const res = withWarning(
      withImage({ node_id: "1:1", _image: { data: "AQID", mimeType: "image/png" } }),
      "Update PluginOS."
    );
    expect(res.content[0]).toEqual({ type: "image", data: "AQID", mimeType: "image/png" });
    expect(res.content).toHaveLength(2);
    const text = res.content[1] as { type: "text"; text: string };
    expect(JSON.parse(text.text)).toEqual({ node_id: "1:1", _warning: "Update PluginOS." });
    expect(res.structuredContent).toEqual({ node_id: "1:1", _warning: "Update PluginOS." });
  });
});
