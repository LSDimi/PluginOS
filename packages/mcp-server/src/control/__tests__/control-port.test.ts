import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { DiscoveryInfo } from "@pluginos/shared";
import { bindControl, probeControl } from "../control-port.js";

const PORT = 9740;

function close(server: Server): Promise<void> {
  return new Promise((r) => {
    if (!server.listening) return r();
    server.close(() => r());
  });
}

describe("bindControl", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) await close(s);
  });

  it("binds a free port, reports busy for a second bind, and binds again once released", async () => {
    const first = createServer();
    const second = createServer();
    const third = createServer();
    servers.push(first, second, third);

    expect(await bindControl(PORT, first)).toBe("bound");
    expect(await bindControl(PORT, second)).toBe("busy");
    expect(second.listening).toBe(false);

    await close(first);
    expect(await bindControl(PORT, third)).toBe("bound");
  });
});

describe("probeControl", () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) await close(server);
    server = null;
  });

  function serve(handler: Parameters<typeof createServer>[1]): Promise<void> {
    server = createServer(handler!);
    return new Promise((r) => server!.listen(PORT, "127.0.0.1", () => r()));
  }

  it("returns null when nothing is listening", async () => {
    expect(await probeControl(PORT)).toBeNull();
  });

  it('returns "foreign" for a plain HTTP server answering 404', async () => {
    await serve((_req, res) => {
      res.writeHead(404);
      res.end("Not found");
    });
    expect(await probeControl(PORT)).toBe("foreign");
  });

  it('returns "foreign" for a 200 that is not valid discovery info', async () => {
    await serve((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ product: "something-else" }));
    });
    expect(await probeControl(PORT)).toBe("foreign");
  });

  it("returns the DiscoveryInfo served at /pluginos", async () => {
    const info: DiscoveryInfo = {
      product: "pluginos",
      protocol: 1,
      role: "daemon",
      packageVersion: "1.0.0",
      startedAt: 123,
      pluginPort: 9500,
      controlPort: PORT,
    };
    await serve((req, res) => {
      if (req.url !== "/pluginos") {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(info));
    });
    expect(await probeControl(PORT)).toEqual(info);
  });
});
