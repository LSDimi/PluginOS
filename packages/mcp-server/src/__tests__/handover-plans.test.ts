import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { probeControl } from "../control/control-port.js";

// Plans survive a daemon handover (Task 8): a plan made on the 1.0.0 daemon is
// applied through the 1.0.1 daemon that took over, in the file it was
// planned on. Real processes, as in multi-session.integration.test.ts.

const __dirname = dirname(fileURLToPath(import.meta.url));
const entry = join(__dirname, "..", "index.ts");
const packageDir = join(__dirname, "..", "..");

// Never the live 9499-9510 range; distinct from the other integration tests.
const CONTROL = 9920;
const RANGE: [number, number] = [9921, 9924];

const FILE = { fileId: "syn_plan_file", fileName: "Plan Board" };
const PLAN = {
  nodeIds: Array.from({ length: 30 }, (_, i) => `1:${i + 1}`),
  pageIds: ["0:1"],
  summary: "Rename 30 layers on 1 page.",
  sample: [{ id: "1:1", from: "a", to: "x-a" }],
  fingerprint: "0badf00d",
  nodeFingerprints: { "1:1": "00000001" },
};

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

/** The bridge plugin in one file: plans writes without `_apply`, applies with it. */
class PlanningPlugin {
  private ws: WebSocket | null = null;
  private stopped = false;
  applied: Array<Record<string, unknown>> = [];
  /** SERVER_HELLOs seen: one per daemon this plugin connected to. */
  connects = 0;

  async start(): Promise<void> {
    await this.connect();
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
      const msg = JSON.parse(raw.toString()) as {
        type: string;
        id?: string;
        params?: Record<string, unknown>;
      };
      if (msg.type === "SERVER_HELLO") {
        this.connects += 1;
        ws.send(
          JSON.stringify({
            type: "status",
            ...FILE,
            currentPage: "Page 1",
            lastUserActivityAt: Date.now(),
          })
        );
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
      } else if (msg.type === "run_operation") {
        const apply = msg.params?._apply as Record<string, unknown> | undefined;
        if (apply) this.applied.push(apply);
        const result = apply ? { renamed: 30, fileId: FILE.fileId } : { _plan: PLAN };
        ws.send(JSON.stringify({ type: "result", id: msg.id, success: true, result }));
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      if (this.ws !== ws || this.stopped) return;
      this.ws = null;
      setTimeout(() => void this.connect().catch(() => {}), 0);
    });
  }

  stop(): void {
    this.stopped = true;
    this.ws?.terminate();
  }
}

type ToolResult = { isError?: boolean; content: Array<{ text: string }> };

describe("plans survive a daemon handover", () => {
  let dir: string;
  const clients: Client[] = [];
  const plugins: PlanningPlugin[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-handover-plans-"));
  });

  afterEach(async () => {
    for (const p of plugins.splice(0)) p.stop();
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  async function startSession(version: string): Promise<Client> {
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
        PLUGINOS_PACKAGE_VERSION_OVERRIDE: version,
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "it", version: "1.0.0" });
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
    return (await c.callTool({ name, arguments: args })) as ToolResult;
  }

  it("a plan made on the old daemon applies through the new one", async () => {
    const a = await startSession("1.0.0");
    await waitFor(async () => !(await call(a, "get_status")).isError, 15_000, "daemon up");
    const plugin = new PlanningPlugin();
    plugins.push(plugin);
    await plugin.start();
    await waitFor(
      async () => {
        const r = await call(a, "list_files");
        return (JSON.parse(r.content[0].text) as { files: unknown[] }).files.length === 1;
      },
      10_000,
      "the file connected"
    );

    const planned = await call(a, "run_operation", {
      name: "rename_layers",
      params: { prefix: "x-" },
    });
    expect(planned.isError).toBeFalsy();
    const { plan_id, counts } = JSON.parse(planned.content[0].text) as {
      plan_id: string;
      counts: { nodes: number; pages: number };
    };
    expect(plan_id).toMatch(/^plan_[0-9a-f]{8}$/);
    expect(counts).toEqual({ nodes: 30, pages: 1 });

    // A newer session attaches: the 1.0.0 daemon hands over to it when idle.
    await startSession("1.0.1");
    await waitFor(
      async () => {
        const info = await probeControl(CONTROL);
        return typeof info === "object" && info?.packageVersion === "1.0.1";
      },
      25_000,
      "/pluginos to report 1.0.1"
    );

    // The old daemon drains, then closes its bridge: the plugin reconnecting
    // proves it is gone, so the apply below can only reach the new daemon
    // (and its imported plan store).
    await waitFor(async () => plugin.connects >= 2, 30_000, "the plugin to reach the new daemon");

    // Session A may still be re-linking: retry transport errors, never a plan error.
    let applied: ToolResult | null = null;
    const deadline = Date.now() + 30_000;
    while (!applied && Date.now() < deadline) {
      const r = await call(a, "run_operation", { plan_id }).catch(() => null);
      if (r?.isError && /^PLAN_/.test(r.content[0].text)) {
        throw new Error(`plan lost in the handover: ${r.content[0].text}`);
      }
      if (r && !r.isError) applied = r;
      else await sleep(200);
    }
    expect(applied).not.toBeNull();
    expect(JSON.parse(applied!.content[0].text).renamed).toBe(30);
    expect(plugin.applied).toEqual([
      { fingerprint: PLAN.fingerprint, nodeFingerprints: PLAN.nodeFingerprints },
    ]);

    // Single use on the new daemon too.
    const again = await call(a, "run_operation", { plan_id });
    expect(again.isError).toBe(true);
    expect(again.content[0].text).toMatch(/^PLAN_NOT_FOUND/);
  }, 90_000);
});
