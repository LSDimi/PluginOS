import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { probeControl } from "../control/control-port.js";

// Primary 1.0 scenario, real processes: two sessions ("Claude" and "Steve")
// each work in their own Figma file. The process hosting the daemon is
// SIGKILLed; a surviving session promotes; the plugins come back in reverse
// order (B first, A late). Neither session may ever act on, or be pointed
// at, the other's file, and no session's stdio may close.

const __dirname = dirname(fileURLToPath(import.meta.url));
const entry = join(__dirname, "..", "index.ts");
const packageDir = join(__dirname, "..", "..");

// Never the live 9499-9510 range.
const CONTROL = 9900;
const RANGE: [number, number] = [9901, 9905];

const FILE_A = { fileId: "syn_file_a", fileName: "Claude Board" };
const FILE_B = { fileId: "syn_file_b", fileName: "Steve Board" };

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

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

/**
 * A stand-in for the bridge plugin open in one file: finds the daemon's
 * plugin port through the control port, reports its file, answers every
 * request with its own file id, and reconnects (after `reconnectDelayMs`)
 * whenever its socket drops.
 */
class MockPlugin {
  private ws: WebSocket | null = null;
  private stopped = false;
  reconnectDelayMs = 0;
  connects = 0;

  constructor(private file: { fileId: string; fileName: string }) {}

  async start(): Promise<void> {
    await this.connect();
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private async connect(): Promise<void> {
    const port = await waitFor(
      async () => {
        const info = await probeControl(CONTROL);
        return typeof info === "object" && info && info.pluginPort ? info.pluginPort : null;
      },
      20_000,
      "a daemon plugin port"
    );
    if (this.stopped) return;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    this.ws = ws;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; id?: string };
      if (msg.type === "SERVER_HELLO") {
        this.connects += 1;
        ws.send(
          JSON.stringify({
            type: "status",
            ...this.file,
            currentPage: "Page 1",
            lastUserActivityAt: Date.now(),
          })
        );
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
      } else if (msg.type === "execute" || msg.type === "run_operation") {
        ws.send(
          JSON.stringify({
            type: "result",
            id: msg.id,
            success: true,
            result: { fileId: this.file.fileId },
          })
        );
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      if (this.ws !== ws || this.stopped) return;
      this.ws = null;
      setTimeout(() => void this.connect().catch(() => {}), this.reconnectDelayMs);
    });
  }

  stop(): void {
    this.stopped = true;
    this.ws?.terminate();
  }
}

interface Session {
  client: Client;
  transport: StdioClientTransport;
  closed: () => boolean;
}

type ToolResult = { isError?: boolean; content: Array<{ text: string }> };

describe("two sessions, two files, host crash", () => {
  let dir: string;
  const clients: Client[] = [];
  const plugins: MockPlugin[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-two-files-"));
  });

  afterEach(async () => {
    for (const p of plugins.splice(0)) p.stop();
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  async function startSession(name: string): Promise<Session> {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entry],
      cwd: packageDir,
      env: {
        ...process.env,
        PLUGINOS_STATE_DIR: dir,
        PLUGINOS_NO_BRIDGE_REFRESH: "1",
        PLUGINOS_CONTROL_PORT: String(CONTROL),
        PLUGINOS_PORT_RANGE: `${RANGE[0]}-${RANGE[1]}`,
      },
      stderr: "pipe",
    });
    let closed = false;
    const client = new Client({ name, version: "1.0.0" });
    await client.connect(transport);
    const prev = transport.onclose;
    transport.onclose = () => {
      closed = true;
      prev?.();
    };
    clients.push(client);
    return { client, transport, closed: () => closed };
  }

  async function call(s: Session, name: string, args: Record<string, unknown> = {}) {
    return (await s.client.callTool({ name, arguments: args })) as ToolResult;
  }

  /** The file id a successful execute_figma ran in. */
  function ranIn(r: ToolResult): string {
    return (JSON.parse(r.content[0].text) as { result: { fileId: string } }).result.fileId;
  }

  it("after SIGKILL of the host, every write (naming its file) lands in its own session's file", async () => {
    // The host only hosts the daemon; Claude and Steve are the two apps.
    const host = await startSession("host");
    await waitFor(async () => !(await call(host, "get_status")).isError, 15_000, "host up");
    const claude = await startSession("Claude");
    const steve = await startSession("Steve");

    const a = new MockPlugin(FILE_A);
    const b = new MockPlugin(FILE_B);
    plugins.push(a, b);
    await a.start();
    await b.start();
    await waitFor(
      async () => {
        const r = await call(claude, "list_files");
        return (JSON.parse(r.content[0].text) as { files: unknown[] }).files.length === 2;
      },
      10_000,
      "both files connected"
    );

    expect((await call(claude, "list_files", { use: FILE_A.fileName })).isError).toBeFalsy();
    expect((await call(steve, "list_files", { use: FILE_B.fileName })).isError).toBeFalsy();
    expect(
      ranIn(await call(claude, "execute_figma", { code: "return 1", file: FILE_A.fileName }))
    ).toBe(FILE_A.fileId);
    expect(
      ranIn(await call(steve, "execute_figma", { code: "return 1", file: FILE_B.fileName }))
    ).toBe(FILE_B.fileId);

    // Reverse-order reconnect: B right away, A late (within the target wait).
    b.reconnectDelayMs = 0;
    a.reconnectDelayMs = 2_500;
    process.kill(host.transport.pid!, "SIGKILL");

    const errors: Array<{ who: string; text: string }> = [];
    const landed = { Claude: [] as string[], Steve: [] as string[] };

    /** Writes from one session until one succeeds (bounded); records everything. */
    // Writes name their file, as the skill tells agents to (SKILL.md).
    const own = { Claude: FILE_A.fileName, Steve: FILE_B.fileName };
    async function writeUntilOk(who: "Claude" | "Steve", s: Session): Promise<void> {
      await waitFor(
        async () => {
          const r = await call(s, "execute_figma", { code: "return 1", file: own[who] });
          if (r.isError) {
            errors.push({ who, text: r.content[0].text });
            return false;
          }
          landed[who].push(ranIn(r));
          return true;
        },
        30_000,
        `${who}'s write after the crash`
      );
    }

    // Issued during the gap, concurrently.
    await Promise.all([writeUntilOk("Claude", claude), writeUntilOk("Steve", steve)]);
    // And again once both plugins are back for sure.
    await waitFor(async () => a.isOpen() && b.isOpen() && a.connects >= 2, 20_000, "A back");
    await Promise.all([writeUntilOk("Claude", claude), writeUntilOk("Steve", steve)]);

    expect(landed.Claude.length).toBeGreaterThanOrEqual(2);
    expect(landed.Steve.length).toBeGreaterThanOrEqual(2);
    expect(landed.Claude.every((id) => id === FILE_A.fileId)).toBe(true);
    expect(landed.Steve.every((id) => id === FILE_B.fileId)).toBe(true);

    for (const e of errors) {
      const other = e.who === "Claude" ? FILE_B : FILE_A;
      expect(e.text).not.toContain(other.fileId);
      expect(e.text).not.toContain(other.fileName);
    }

    // Status never presents the other session's file as this one's.
    const st = JSON.parse((await call(claude, "get_status")).content[0].text) as {
      fileId: string | null;
      target: { fileId: string; connected: boolean };
    };
    expect(st.target).toMatchObject({ fileId: FILE_A.fileId, connected: true });
    expect(st.fileId).toBe(FILE_A.fileId);

    expect(claude.closed()).toBe(false);
    expect(steve.closed()).toBe(false);
  }, 90_000);
});
