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
import { createDiagnoser } from "./diagnose/scan.js";
import { AgentEndpoint } from "./agent/daemon-endpoint.js";
import { UpgradeRouter } from "./agent/upgrade-router.js";
import { SessionRegistry } from "./sessions/session-registry.js";
import { DaemonLifetime } from "./lifetime.js";
import { bindControl } from "./control/control-port.js";
import {
  HandoverCoordinator,
  shouldHandOver,
  DRAIN_MAX_MS,
  HANDOVER_RECHECK_MS,
} from "./control/handover.js";
import type { HandoverState } from "./agent/protocol.js";
import { getPackageVersion } from "./version.js";
import { PlanStore } from "./plans.js";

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
  /** Sessions carried over from the previous daemon by a handover; their
   *  shims re-attach by sessionId and keep their sticky targets. */
  importSessions?: HandoverState["sessions"];
  /** Plans carried over by a handover (they keep their age). */
  importPlans?: HandoverState["plans"];
}

export interface DaemonHandle {
  controlPort: number;
  pluginPort: number;
  bridge: IPluginBridge;
  agentEndpoint: AgentEndpoint;
  startedAt: number;
  /** Fired once this daemon has handed its role to a newer process (before
   *  in-flight calls drain; `closed` settles once it is fully torn down).
   *  The hosting process keeps running as a plain session. */
  onHandedOver?(cb: (closed: Promise<void>) => void): void;
  close(): Promise<void>;
}

/** Stop accepting without waiting for open (upgraded) sockets to drain. */
function stopListening(server: Server): void {
  if (server.listening) server.close();
}

function relisten(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const onError = (): void => {
      server.removeListener("listening", onListening);
      resolve(false);
    };
    const onListening = (): void => {
      server.removeListener("error", onError);
      resolve(true);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, process.env.PLUGINOS_HOST || "127.0.0.1");
  });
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
  const sessions = new SessionRegistry();
  sessions.import(opts.importSessions ?? []);
  // One plan store per daemon, like the write queue.
  const plans = new PlanStore();
  plans.import(opts.importPlans ?? []);
  const bridge = new WebSocketPluginBridge({
    httpServer: pluginServer,
    portRange: opts.portRange,
    registry: sessions,
  });
  // Register /agent before binding so a shim that sees our /pluginos answer
  // can attach immediately.
  const agentEndpoint = new AgentEndpoint(
    bridge,
    packageVersion,
    sessions,
    createDiagnoser({ portRange: opts.portRange, controlPort: opts.controlPort }),
    undefined,
    plans
  );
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
  let handedOver = false;
  const handedOverCbs: Array<(closed: Promise<void>) => void> = [];
  let recheckTimer: NodeJS.Timeout | null = null;
  let released: Promise<void> | null = null;
  const cleanup = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (recheckTimer) clearTimeout(recheckTimer);
    lifetime.dispose();
    unregisterShutdownHandlers();
    agentEndpoint.onCountChange(() => {});
    agentEndpoint.onAttach(() => {});
    await teardownServers();
    // After a handover state.json belongs to the new daemon.
    if (!handedOver) await rm(stateFilePath, { force: true }).catch(() => {});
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

  // Release the role: tell the hosting session first (so it re-attaches to
  // the new daemon instead of its own), then let in-flight calls finish on
  // this bridge — each agent is dropped once idle and its shim re-links
  // through the decide loop — then tear down.
  const finishHandover = (): Promise<void> => {
    if (released) return released;
    if (closed) return Promise.resolve();
    handedOver = true;
    lifetime.dispose();
    console.error(
      "[daemon] Handed over to a newer daemon; draining, then continuing as a session."
    );
    released = agentEndpoint.drain(DRAIN_MAX_MS).then(cleanup);
    for (const cb of handedOverCbs.splice(0)) {
      try {
        cb(released);
      } catch {
        // a listener's failure must not keep the old role alive
      }
    }
    return released;
  };

  const coordinator = new HandoverCoordinator({
    isIdle: () => agentEndpoint.isIdle(),
    exportState: () => sessions.export(),
    // From here the new daemon owns the plans: this one stops handing them
    // out (unsealed again if the handover aborts). Connection ids are this
    // bridge's own, so they do not travel; the new daemon checks names.
    exportPlans: () => {
      plans.seal();
      return plans.export().map((p) => ({ ...p, connId: null }));
    },
    closeListeners: async () => {
      stopListening(controlServer);
      stopListening(pluginServer);
    },
    rebind: async () => {
      if ((await bindControl(opts.controlPort, controlServer)) === "busy") {
        // Someone else claimed the control port meanwhile: they are the
        // daemon now, so stand down rather than run a second one.
        void finishHandover();
        return;
      }
      if (!(await relisten(pluginServer, boundPluginPort))) {
        console.error(`[daemon] Handover aborted but plugin port ${boundPluginPort} is gone.`);
      }
    },
    controlPort: opts.controlPort,
  });
  let handoverRunning = false;
  const maybeHandOver = (): void => {
    if (handoverRunning || closed || handedOver) return;
    const newest = agentEndpoint.newestAgent();
    if (!newest || !shouldHandOver(packageVersion, newest.packageVersion)) return;
    handoverRunning = true;
    console.error(
      `[daemon] Newer session ${newest.packageVersion} attached; handing over when idle.`
    );
    void coordinator
      .offerTo(newest.socket)
      .then((result) => {
        if (result === "done") return finishHandover();
        plans.unseal();
        return undefined;
      })
      .catch((err: unknown) => {
        if (!handedOver) plans.unseal();
        console.error(`[daemon] handover failed: ${String(err)}`);
      })
      .finally(() => {
        handoverRunning = false;
        scheduleRecheck();
      });
  };
  // An aborted handover (never idle, new daemon failed) is retried slowly
  // while a newer shim is still attached.
  const scheduleRecheck = (): void => {
    if (closed || handedOver || recheckTimer) return;
    recheckTimer = setTimeout(() => {
      recheckTimer = null;
      maybeHandOver();
    }, HANDOVER_RECHECK_MS);
    recheckTimer.unref?.();
  };
  agentEndpoint.onAttach(maybeHandOver);
  // A newer shim may have attached before this wiring existed.
  maybeHandOver();

  return {
    controlPort: opts.controlPort,
    pluginPort: boundPluginPort,
    bridge,
    agentEndpoint,
    startedAt,
    onHandedOver(cb: (closed: Promise<void>) => void): void {
      if (released) cb(released);
      else handedOverCbs.push(cb);
    },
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
