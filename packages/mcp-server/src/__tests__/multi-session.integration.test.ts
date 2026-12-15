import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { createConnection } from "node:net";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { probeControl } from "../control/control-port.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const entry = join(__dirname, "..", "index.ts");
const packageDir = join(__dirname, "..", "..");

const CONTROL = 9719;
const RANGE: [number, number] = [9720, 9723];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Bounded polling: resolve once `check` is truthy, else throw at the deadline. */
async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  what: string
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check().catch(() => null);
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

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

async function listenersInRange(): Promise<number[]> {
  const bound: number[] = [];
  for (let p = RANGE[0]; p <= RANGE[1]; p++) if (await isListening(p)) bound.push(p);
  return bound;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A tiny HTTP server in its own process (so it has a real, distinct pid). */
async function spawnFakeServer(port: number, path: string, body: unknown): Promise<ChildProcess> {
  const script = `
    const http = require("node:http");
    const body = JSON.stringify(${JSON.stringify(body)}).replace('"__PID__"', String(process.pid));
    http.createServer((req, res) => {
      if (req.url === ${JSON.stringify(path)}) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
      } else { res.writeHead(404); res.end(); }
    }).listen(${port}, "127.0.0.1", () => process.stdout.write("ready\\n"));
  `;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`fake server exited ${code}`)));
  });
  return child;
}

describe("multi-session integration", () => {
  let dir: string;
  const clients: Client[] = [];
  const fakes: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-multi-"));
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) {
      await c.close().catch(() => {});
    }
    for (const stop of fakes.splice(0)) await stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  interface Session {
    client: Client;
    transport: StdioClientTransport;
    closed: () => boolean;
    listChanged: () => number;
  }

  async function startSession(version?: string): Promise<Session> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entry],
      cwd: packageDir,
      env: {
        ...process.env,
        PLUGINOS_STATE_DIR: dir,
        PLUGINOS_NO_BRIDGE_REFRESH: "1",
        // Distinct from daemon.test.ts (9729-9733): vitest runs files in parallel.
        PLUGINOS_CONTROL_PORT: String(CONTROL),
        PLUGINOS_PORT_RANGE: `${RANGE[0]}-${RANGE[1]}`,
        ...(version ? { PLUGINOS_PACKAGE_VERSION_OVERRIDE: version } : {}),
      },
      stderr: "pipe",
    });
    let closed = false;
    let listChanged = 0;
    const client = new Client({ name: "it", version: "1.0.0" });
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      listChanged += 1;
    });
    await client.connect(transport);
    // Chain after connect(): Client installs its own onclose there.
    const prev = transport.onclose;
    transport.onclose = () => {
      closed = true;
      prev?.();
    };
    clients.push(client);
    return { client, transport, closed: () => closed, listChanged: () => listChanged };
  }

  async function spawnSession(version?: string): Promise<Client> {
    return (await startSession(version)).client;
  }

  async function agentCount(client: Client): Promise<number> {
    const res = (await client.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    return JSON.parse(res.content[0].text).attachedAgents as number;
  }

  it("two sessions share one daemon; the second attaches instead of reaping", async () => {
    const a = await spawnSession();
    const toolsA = await a.listTools();
    expect(toolsA.tools.map((t) => t.name)).toContain("run_operation");
    expect(await agentCount(a)).toBe(1);

    const b = await spawnSession();
    const toolsB = await b.listTools();
    expect(toolsB.tools.length).toBe(toolsA.tools.length);
    expect(await agentCount(b)).toBe(2);

    // Session A must still be alive — the old behavior would have reaped it.
    expect(await agentCount(a)).toBe(2);
  }, 30_000);

  it("a surviving session promotes to daemon when the host session dies", async () => {
    const a = await spawnSession();
    await a.listTools();
    const b = await spawnSession();
    expect(await agentCount(b)).toBe(2);

    // Kill A (the daemon host). close() terminates the child process.
    await clients.splice(clients.indexOf(a), 1)[0].close();

    // B re-links (promotes) in the background; keep calling until it answers.
    let recovered = 0;
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      try {
        recovered = await agentCount(b);
        if (recovered === 1) break;
      } catch {
        // between daemons — expected transiently
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(recovered).toBe(1);
    const tools = await b.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("run_operation");
  }, 40_000);

  async function status(client: Client): Promise<{ isError?: boolean; text: string }> {
    const res = (await client.callTool({ name: "get_status", arguments: {} })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: res.isError, text: res.content[0].text };
  }

  it("three mixed versions share one daemon", async () => {
    const a = await spawnSession("1.1.0");
    expect(await agentCount(a)).toBe(1);
    const b = await spawnSession("1.0.0");
    expect(await agentCount(b)).toBe(2);
    const c = await spawnSession("1.0.5");
    expect(await agentCount(c)).toBe(3);
    expect(await agentCount(a)).toBe(3);

    const info = await probeControl(CONTROL);
    expect(info).not.toBeNull();
    expect(info).not.toBe("foreign");
    expect((info as { packageVersion: string }).packageVersion).toBe("1.1.0");
    expect(await isListening(CONTROL)).toBe(true);
    expect(await listenersInRange()).toHaveLength(1);
  }, 40_000);

  it("newer patch triggers handover without closing stdio", async () => {
    const a = await startSession("1.0.0");
    expect(await agentCount(a.client)).toBe(1);
    const b = await startSession("1.0.0");
    expect(await agentCount(b.client)).toBe(2);
    const c = await startSession("1.0.1");

    await waitFor(
      async () => {
        const info = await probeControl(CONTROL);
        return typeof info === "object" && info?.packageVersion === "1.0.1";
      },
      // Handover waits for an idle moment and a port release: ~3 s locally,
      // over 10 s on a loaded CI runner.
      25_000,
      "/pluginos to report 1.0.1"
    );

    // Every session answers through the new daemon once all three re-linked.
    for (const s of [a, b, c]) {
      await waitFor(async () => (await agentCount(s.client)) === 3, 15_000, "3 agents");
    }
    for (const s of [a, b]) {
      await waitFor(async () => s.listChanged() > 0, 5_000, "tools/list_changed");
    }
    expect([a.closed(), b.closed(), c.closed()]).toEqual([false, false, false]);
    expect(await listenersInRange()).toHaveLength(1);
  }, 90_000);

  it("sigkill promotion", async () => {
    const a = await startSession();
    expect(await agentCount(a.client)).toBe(1);
    const b = await startSession();
    const c = await startSession();
    expect(await agentCount(c.client)).toBe(3);

    const hostPid = a.transport.pid!;
    process.kill(hostPid, "SIGKILL");
    const killedAt = Date.now();

    // Issued during the gap: must resolve (result or isError), never a transport close.
    const gap = await status(b.client);
    if (gap.isError) expect(gap.text).toContain("daemon restarting");

    await waitFor(
      async () => {
        const s = await status(c.client);
        return !s.isError;
      },
      10_000,
      "a surviving session to answer"
    );
    expect(Date.now() - killedAt).toBeLessThan(2_000);

    const survivors = [b.transport.pid, c.transport.pid];
    const statePath = join(dir, "v1", "state.json");
    await waitFor(
      async () => {
        const st = JSON.parse(await readFile(statePath, "utf8")) as { pid: number };
        return survivors.includes(st.pid) && (await isListening(CONTROL));
      },
      5_000,
      "control port bound by a surviving pid"
    );
    expect(b.closed()).toBe(false);
    expect(c.closed()).toBe(false);
  }, 60_000);

  it("legacy server and pid file are ignored", async () => {
    const fake = await spawnFakeServer(RANGE[0], "/state.json", {
      version: 1,
      pid: "__PID__",
      port: RANGE[0],
      serverVersion: "0.8.1",
    });
    fakes.push(async () => {
      fake.kill();
    });
    await mkdir(dir, { recursive: true });
    const pidFile = join(dir, "server.pid");
    await writeFile(pidFile, String(fake.pid));

    const a = await spawnSession();
    const b = await spawnSession();
    expect(await agentCount(b)).toBe(2);
    expect(await agentCount(a)).toBe(2);

    const info = await probeControl(CONTROL);
    expect(typeof info).toBe("object");
    const pluginPort = (info as { pluginPort: number }).pluginPort;
    expect(pluginPort).not.toBe(RANGE[0]);
    expect(pluginPort).toBeGreaterThanOrEqual(RANGE[0]);
    expect(pluginPort).toBeLessThanOrEqual(RANGE[1]);
    expect(isAlive(fake.pid!)).toBe(true);
    expect(await readFile(pidFile, "utf8")).toBe(String(fake.pid));
  }, 40_000);

  it("incompatible protocol is blocked, not competing", async () => {
    const other = PLUGINOS_PROTOCOL + 1;
    const server: Server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          product: "pluginos",
          protocol: other,
          role: "daemon",
          packageVersion: "2.0.0",
          startedAt: Date.now(),
          pluginPort: null,
          controlPort: CONTROL,
        })
      );
    });
    await new Promise<void>((r) => server.listen(CONTROL, "127.0.0.1", () => r()));
    fakes.push(() => new Promise<void>((r) => server.close(() => r())));

    const a = await spawnSession();
    const s = await status(a);
    expect(s.isError).toBe(true);
    expect(s.text).toContain(`protocol ${other}`);
    expect(s.text).toContain("npx pluginos doctor");
    expect(await listenersInRange()).toEqual([]);
  }, 30_000);
});
