import { readFileSync, existsSync, unlinkSync } from "node:fs";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PLUGINOS_PRODUCT,
  PLUGINOS_PROTOCOL,
  type DiscoveryInfo,
  type IPluginBridge,
} from "@pluginos/shared";
import { createHttpServer } from "./http-server.js";
import { WebSocketPluginBridge } from "./WebSocketPluginBridge.js";
import { AgentEndpoint } from "./agent/daemon-endpoint.js";
import { UpgradeRouter } from "./agent/upgrade-router.js";
import { DaemonLifetime } from "./lifetime.js";
import { bindControl } from "./control/control-port.js";
import { getPackageVersion } from "./version.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadUiContent(): string {
  const candidates = [
    join(__dirname, "../../bridge-plugin/dist/ui.html"),
    join(process.cwd(), "packages/bridge-plugin/dist/ui.html"),
    join(__dirname, "ui.html"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) {
      return readFileSync(path, "utf-8");
    }
  }
  return "<html><body><p>PluginOS UI not found. Run: npm run build -w packages/bridge-plugin</p></body></html>";
}

export interface DaemonOptions {
  controlPort: number;
  portRange: [number, number];
  stateDir: string;
  graceMs?: number;
  onExpire?: () => void;
}

export interface DaemonHandle {
  controlPort: number;
  pluginPort: number;
  bridge: IPluginBridge;
  agentEndpoint: AgentEndpoint;
  startedAt: number;
  close(): Promise<void>;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
    // Drop idle keep-alive sockets so close() resolves promptly.
    server.closeIdleConnections();
  });
}

/** Informational only (read by doctor); never used for role decisions. */
async function writeStateFile(path: string, body: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(body, null, 2));
  await rename(tmp, path);
}

/**
 * Become the daemon: claim the control port atomically, then bind a plugin
 * port. `{ mode: "busy" }` means another process holds the control port —
 * the caller should re-run the role decision and attach to it.
 *
 * Control server: GET /pluginos, WS /agent.
 * Plugin server (first free port in range): GET /pluginos, /ui, /health, WS /.
 */
export async function runDaemon(opts: DaemonOptions): Promise<DaemonHandle | { mode: "busy" }> {
  const packageVersion = getPackageVersion();
  const startedAt = Date.now();
  let pluginPort: number | null = null;
  const discovery = (): DiscoveryInfo => ({
    product: PLUGINOS_PRODUCT,
    protocol: PLUGINOS_PROTOCOL,
    role: "daemon",
    packageVersion,
    startedAt,
    pluginPort,
    controlPort: opts.controlPort,
  });

  const controlServer = createHttpServer({ discovery });
  const controlRouter = new UpgradeRouter(controlServer);
  const pluginServer = createHttpServer({ discovery, ui: loadUiContent });
  const bridge = new WebSocketPluginBridge({ httpServer: pluginServer, portRange: opts.portRange });
  // Register /agent before binding so a shim that sees our /pluginos answer
  // can attach immediately.
  const agentEndpoint = new AgentEndpoint(bridge, packageVersion);
  agentEndpoint.register(controlRouter);

  const teardownServers = async (): Promise<void> => {
    await agentEndpoint.close().catch(() => {});
    await bridge.close().catch(() => {});
    await closeServer(pluginServer);
    await closeServer(controlServer);
  };

  if ((await bindControl(opts.controlPort, controlServer)) === "busy") {
    await agentEndpoint.close().catch(() => {});
    return { mode: "busy" };
  }

  const stateFilePath = join(opts.stateDir, "state.json");
  try {
    pluginPort = await bridge.start();
    console.error(
      `PluginOS daemon: control on ${opts.controlPort}, plugin WebSocket + HTTP on ${pluginPort}`
    );
    await writeStateFile(stateFilePath, { ...discovery(), pid: process.pid });
  } catch (err) {
    await teardownServers();
    await rm(stateFilePath, { force: true }).catch(() => {});
    throw err;
  }
  const boundPluginPort = pluginPort;

  const unregisterShutdownHandlers = registerShutdownHandlers(stateFilePath);

  let closed = false;
  const cleanup = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    lifetime.dispose();
    unregisterShutdownHandlers();
    agentEndpoint.onCountChange(() => {});
    await teardownServers();
    await rm(stateFilePath, { force: true }).catch(() => {});
  };

  const lifetime = new DaemonLifetime({
    graceMs: opts.graceMs,
    onExpire:
      opts.onExpire ??
      (() => {
        console.error("[daemon] No agents attached after grace period. Exiting.");
        void cleanup().finally(() => process.exit(0));
      }),
  });
  agentEndpoint.onCountChange((n) => lifetime.update(n));
  // An agent may have attached between bindControl and the wiring above.
  lifetime.update(agentEndpoint.getCount());

  return {
    controlPort: opts.controlPort,
    pluginPort: boundPluginPort,
    bridge,
    agentEndpoint,
    startedAt,
    close: cleanup,
  };
}

// Our own process's signals only: remove the informational state.json on the
// way out. Returns an unregister function so repeated runDaemon()+close()
// cycles don't accumulate process listeners.
function registerShutdownHandlers(stateFilePath: string): () => void {
  const onSignal = (): void => {
    process.exit(0);
  };
  const onExit = (): void => {
    try {
      unlinkSync(stateFilePath);
    } catch {
      // ignored
    }
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
  process.on("exit", onExit);
  return () => {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    process.off("exit", onExit);
  };
}
