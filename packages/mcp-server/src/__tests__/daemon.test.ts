import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, access, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { runDaemon, type DaemonHandle } from "../daemon.js";
import { decideRole } from "../role.js";
import { stateDirV1 } from "../control/paths.js";
import { connectDaemonLink } from "../shim/daemon-link.js";
import { LinkManager } from "../shim/link-manager.js";
import { createShimServer } from "../shim/passthrough-server.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAgentHello, parseAgentMessage } from "../agent/protocol.js";

const CONTROL = 9729;
const RANGE: [number, number] = [9730, 9733];

async function getJson(port: number, path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** True when something accepts TCP connections on 127.0.0.1:port. */
function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: "127.0.0.1", port });
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => resolve(false));
  });
}

/** Client-side /agent handshake, mirroring daemon-endpoint.test.ts. */
async function openAgentSocket(port: number): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const helloReply = new Promise<void>((resolve, reject) => {
    ws.once("message", (data) => {
      const msg = parseAgentMessage(data.toString());
      if (msg?.type === "DAEMON_HELLO") resolve();
      else reject(new Error(`bad reply: ${String(data)}`));
    });
  });
  ws.send(JSON.stringify(createAgentHello("1.0.0")));
  await helloReply;
  return ws;
}

describe("runDaemon", () => {
  let dir: string;
  let handle: DaemonHandle | null = null;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-daemon-"));
    vi.stubEnv("PLUGINOS_STATE_DIR", dir);
  });
  afterEach(async () => {
    if (handle) await handle.close();
    handle = null;
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("serves /pluginos on the control and plugin ports, refuses a second daemon, and writes only v1 state", async () => {
    const result = await runDaemon({
      controlPort: CONTROL,
      portRange: RANGE,
      stateDir: stateDirV1(),
      onExpire: () => {},
    });
    expect(result).not.toHaveProperty("mode");
    handle = result as DaemonHandle;
    expect(handle.controlPort).toBe(CONTROL);
    expect(handle.pluginPort).toBeGreaterThanOrEqual(RANGE[0]);
    expect(handle.pluginPort).toBeLessThanOrEqual(RANGE[1]);

    const expected = { product: "pluginos", protocol: 1, role: "daemon" };
    const fromControl = await getJson(CONTROL, "/pluginos");
    const fromPlugin = await getJson(handle.pluginPort, "/pluginos");
    expect(fromControl).toMatchObject(expected);
    expect(fromPlugin).toMatchObject(expected);
    expect(fromControl).toMatchObject({ controlPort: CONTROL, pluginPort: handle.pluginPort });
    expect(fromPlugin).toEqual(fromControl);

    const second = await runDaemon({
      controlPort: CONTROL,
      portRange: RANGE,
      stateDir: stateDirV1(),
      onExpire: () => {},
    });
    expect(second).toEqual({ mode: "busy" });

    expect(await exists(join(dir, "v1", "state.json"))).toBe(true);
    const onDisk = JSON.parse(await readFile(join(dir, "v1", "state.json"), "utf8"));
    expect(onDisk).toMatchObject({
      ...expected,
      controlPort: CONTROL,
      pluginPort: handle.pluginPort,
    });
    expect(await exists(join(dir, "server.pid"))).toBe(false);
    expect(await exists(join(dir, "state.json"))).toBe(false);

    await handle.close();
    handle = null;
    expect(await exists(join(dir, "v1", "state.json"))).toBe(false);
    expect(await isListening(CONTROL)).toBe(false);
  });

  it("serves /ui and /health on the plugin port only, and /state.json (legacy probe) on the plugin port only", async () => {
    handle = (await runDaemon({
      controlPort: CONTROL,
      portRange: RANGE,
      stateDir: stateDirV1(),
      onExpire: () => {},
    })) as DaemonHandle;
    expect((await fetch(`http://127.0.0.1:${handle.pluginPort}/ui?protocol=1`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${handle.pluginPort}/health`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${CONTROL}/ui`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${handle.pluginPort}/state.json`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${CONTROL}/state.json`)).status).toBe(404);
  });

  it("releases the control port when no plugin port is free", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(9733, "127.0.0.1", () => r()));
    try {
      await expect(
        runDaemon({
          controlPort: CONTROL,
          portRange: [9733, 9733],
          stateDir: stateDirV1(),
          onExpire: () => {},
        })
      ).rejects.toThrow(/No available port/);
      expect(await isListening(CONTROL)).toBe(false);
      expect(await exists(join(dir, "v1", "state.json"))).toBe(false);
    } finally {
      await new Promise<void>((r) => blocker.close(() => r()));
    }
  });

  it("does not resurrect state.json when an agent is still attached at close", async () => {
    handle = (await runDaemon({
      controlPort: CONTROL,
      portRange: RANGE,
      stateDir: stateDirV1(),
      onExpire: () => {},
    })) as DaemonHandle;
    const ws = await openAgentSocket(CONTROL);
    await vi.waitFor(() => expect(handle!.agentEndpoint.getCount()).toBe(1));
    await handle.close();
    handle = null;
    await new Promise((r) => setTimeout(r, 150));
    expect(await exists(join(dir, "v1", "state.json"))).toBe(false);
    ws.close();
  });
});

describe("shim role via LinkManager", () => {
  let dir: string;
  const managers: LinkManager[] = [];
  let foreign: Server | null = null;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-role-"));
    vi.stubEnv("PLUGINOS_STATE_DIR", dir);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    for (const m of managers.splice(0)) await m.stop();
    if (foreign) await new Promise<void>((r) => foreign!.close(() => r()));
    foreign = null;
    consoleErrorSpy.mockRestore();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  function manager(opts: { graceMs?: number; onExpire?: () => void } = {}): LinkManager {
    const m = new LinkManager({
      decideRole: () => decideRole({ controlPort: CONTROL }),
      connectLink: (port) => connectDaemonLink(port, "1.0.0"),
      startDaemon: () =>
        runDaemon({
          controlPort: CONTROL,
          portRange: RANGE,
          stateDir: stateDirV1(),
          graceMs: opts.graceMs,
          onExpire: opts.onExpire ?? (() => {}),
        }),
      jitterMs: () => 1,
      retryDelayMs: 10,
    });
    managers.push(m);
    return m;
  }

  it("control port held by foreign server", async () => {
    foreign = createServer((_req, res) => {
      res.writeHead(404);
      res.end("Not found");
    });
    await new Promise<void>((r) => foreign!.listen(CONTROL, "127.0.0.1", () => r()));

    const m = manager();
    await m.start();

    expect(m.blockedReason()).toEqual({ mode: "foreign", port: CONTROL });
    expect(m.isHosting()).toBe(false);
    expect(m.isLinked()).toBe(false);
    expect(await m.waitForLink(50)).toBeNull();
    for (let p = RANGE[0]; p <= RANGE[1]; p++) {
      expect(await isListening(p)).toBe(false);
    }

    // Agents get the port and the doctor pointer, not a retry invitation.
    const shim = createShimServer(
      () => m.waitForLink(1000),
      "1.0.0",
      () => m.blockedReason()
    );
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await shim.connect(st);
    const front = new Client({ name: "agent", version: "1.0.0" });
    await front.connect(ct);
    const result = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      `PluginOS control port ${CONTROL} is held by a non-PluginOS process; run \`npx pluginos doctor\`.`
    );
    await front.close();
  });

  it("host stdio close lingers while agents attached", async () => {
    const onExpire = vi.fn();
    const host = manager({ graceMs: 200, onExpire });
    await host.start();
    expect(host.isHosting()).toBe(true);

    const agent = manager();
    await agent.start();
    expect(agent.isHosting()).toBe(false);
    const client = await agent.waitForLink(1000);
    expect(client).not.toBeNull();

    expect(await host.handleStdioClosed()).toBe("linger");

    // The host's loopback detach lands on the daemon asynchronously; the
    // attached agent keeps getting answers throughout.
    await vi.waitFor(async () => {
      const res = (await client!.callTool({ name: "get_status", arguments: {} })) as {
        content: Array<{ text: string }>;
      };
      expect(JSON.parse(res.content[0].text).attachedAgents).toBe(1);
    });
    expect(onExpire).not.toHaveBeenCalled();

    await agent.stop();
    managers.splice(managers.indexOf(agent), 1);
    await vi.waitFor(() => expect(onExpire).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });
});
