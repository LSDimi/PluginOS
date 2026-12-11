import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { homedir } from "node:os";
import { displayManifestPath } from "../bridge-paths.js";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";

describe("WebSocketPluginBridge", () => {
  let server: WebSocketPluginBridge;

  afterEach(async () => {
    if (server) await server.close();
  });

  it("starts on the specified port", async () => {
    server = new WebSocketPluginBridge({ portRange: [9550, 9550] });
    const port = await server.start();
    expect(port).toBe(9550);
  });

  it("emits SERVER_HELLO with protocol and packageVersion on connect", async () => {
    server = new WebSocketPluginBridge({ portRange: [9549, 9549] });
    await server.start();

    const client = new WebSocket("ws://localhost:9549");
    const firstMessage = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("no hello within 1s")), 1000);
      client.on("message", (data) => {
        clearTimeout(timeout);
        resolve(data.toString());
      });
      client.on("error", reject);
    });

    const parsed = JSON.parse(firstMessage);
    expect(parsed.type).toBe("SERVER_HELLO");
    expect(parsed.protocol).toBe(PLUGINOS_PROTOCOL);
    expect(parsed.packageVersion).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/);
    // The pre-1.0 `version` field is gone: only `protocol` gates compatibility.
    expect(parsed).not.toHaveProperty("version");
    // For the plugin's update screen: the real manifest path and this OS.
    expect(parsed.manifestPath).toBe(displayManifestPath());
    // Privacy: the hello (readable by any page via Origin null) never carries the home dir.
    expect(firstMessage).not.toContain(homedir());
    expect(parsed.platform).toBe(process.platform);

    client.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("accepts connections and tracks files", async () => {
    server = new WebSocketPluginBridge({ portRange: [9551, 9551] });
    await server.start();

    const client = new WebSocket("ws://localhost:9551");
    await new Promise<void>((r) => client.on("open", r));

    client.send(
      JSON.stringify({
        type: "status",
        fileId: "file1",
        fileName: "Test File",
        currentPage: "Page 1",
      })
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(server.isConnected("file1")).toBe(true);
    expect(server.listFiles()).toHaveLength(1);
    expect(server.getStatus().connectedFiles).toBe(1);

    client.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("tracks multiple files and reports the most recent one in status", async () => {
    server = new WebSocketPluginBridge({ portRange: [9552, 9552] });
    await server.start();

    const client1 = new WebSocket("ws://localhost:9552");
    await new Promise<void>((r) => client1.on("open", r));
    client1.send(
      JSON.stringify({ type: "status", fileId: "file1", fileName: "File 1", currentPage: "P1" })
    );

    const client2 = new WebSocket("ws://localhost:9552");
    await new Promise<void>((r) => client2.on("open", r));
    client2.send(
      JSON.stringify({ type: "status", fileId: "file2", fileName: "File 2", currentPage: "P1" })
    );

    await new Promise((r) => setTimeout(r, 50));

    expect(server.listFiles()).toHaveLength(2);
    expect(server.getStatus().fileId).toBe("file2"); // Most recent
    expect(server.isConnected("file1")).toBe(true);
    expect(server.isConnected("file2")).toBe(true);

    client1.close();
    client2.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("sends message and receives response", async () => {
    server = new WebSocketPluginBridge({ portRange: [9553, 9553] });
    await server.start();

    const client = new WebSocket("ws://localhost:9553");
    await new Promise<void>((r) => client.on("open", r));
    client.send(
      JSON.stringify({ type: "status", fileId: "file1", fileName: "F1", currentPage: "P1" })
    );

    client.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === "run_operation") {
        client.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: 42 }));
      }
    });

    await new Promise((r) => setTimeout(r, 50));

    const { createRunOperationMessage } = await import("@pluginos/shared");
    const msg = createRunOperationMessage("test_op", {});
    const result = await server.sendAndWait(msg);
    expect(result.success).toBe(true);
    expect(result.result).toBe(42);

    client.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("times out if no response", async () => {
    server = new WebSocketPluginBridge({ portRange: [9554, 9554] });
    await server.start();

    const client = new WebSocket("ws://localhost:9554");
    await new Promise<void>((r) => client.on("open", r));
    client.send(
      JSON.stringify({ type: "status", fileId: "file1", fileName: "F1", currentPage: "P1" })
    );

    await new Promise((r) => setTimeout(r, 50));

    const { createRunOperationMessage } = await import("@pluginos/shared");
    const msg = createRunOperationMessage("test_op", {});
    await expect(server.sendAndWait(msg, 500)).rejects.toThrow(
      "No response or progress for 500 ms"
    );

    client.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("rejects when targeting non-existent file", async () => {
    server = new WebSocketPluginBridge({ portRange: [9555, 9555] });
    await server.start();

    const { createRunOperationMessage } = await import("@pluginos/shared");
    const msg = createRunOperationMessage("test_op", {});
    await expect(server.sendAndWait(msg, 1000, "nonexistent")).rejects.toThrow(/not connected/i);
  });

  it("only rejects pending requests for the disconnected file, not all files", async () => {
    server = new WebSocketPluginBridge({ portRange: [9557, 9557] });
    await server.start();

    // Connect two files
    const client1 = new WebSocket("ws://localhost:9557");
    await new Promise<void>((r) => client1.on("open", r));
    client1.send(
      JSON.stringify({ type: "status", fileId: "file1", fileName: "File 1", currentPage: "P1" })
    );

    const client2 = new WebSocket("ws://localhost:9557");
    await new Promise<void>((r) => client2.on("open", r));
    client2.send(
      JSON.stringify({ type: "status", fileId: "file2", fileName: "File 2", currentPage: "P1" })
    );

    // client2 responds to operations, but only AFTER a delay so file1 can disconnect first
    client2.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === "run_operation") {
        setTimeout(() => {
          client2.send(JSON.stringify({ id: msg.id, type: "result", success: true, result: "ok" }));
        }, 100);
      }
    });

    await new Promise((r) => setTimeout(r, 50));

    // Send a request to file2
    const { createRunOperationMessage } = await import("@pluginos/shared");
    const msg = createRunOperationMessage("test_op", {});
    const resultPromise = server.sendAndWait(msg, 5000, "file2");

    // Disconnect file1 (NOT file2) before client2 responds
    client1.close();
    await new Promise((r) => setTimeout(r, 50));

    // file2's request should still resolve — not be rejected by file1's disconnect
    const result = await resultPromise;
    expect(result.success).toBe(true);
    expect(result.result).toBe("ok");

    client2.close();
    await new Promise((r) => setTimeout(r, 50));
  });

  it("tracks file status from plugin", async () => {
    server = new WebSocketPluginBridge({ portRange: [9556, 9556] });
    await server.start();

    const client = new WebSocket("ws://localhost:9556");
    await new Promise<void>((resolve) => client.on("open", resolve));

    client.send(
      JSON.stringify({
        type: "status",
        fileId: "abc123",
        fileName: "My Design",
        currentPage: "Page 1",
      })
    );

    await new Promise((r) => setTimeout(r, 50));

    const status = server.getStatus();
    expect(status.connected).toBe(true);
    expect(status.fileId).toBe("abc123");
    expect(status.fileName).toBe("My Design");
    client.close();
  });
});
