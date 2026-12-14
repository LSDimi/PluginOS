import { randomUUID } from "node:crypto";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { runDaemon } from "./daemon.js";
import { decideRole } from "./role.js";
import { connectDaemonLink, ELICIT_SHIM_TIMEOUT_MS } from "./shim/daemon-link.js";
import { blockedMessage, createShimServer, LINK_WAIT_MS } from "./shim/passthrough-server.js";
import { LinkManager } from "./shim/link-manager.js";
import { createSessionLabelUpdate, type HandoverState } from "./agent/protocol.js";
import { detectHostApp, sessionLabel } from "./sessions/host-app.js";
import { controlPortFromEnv, stateDirV1 } from "./control/paths.js";
import { getPackageVersion } from "./version.js";
import { refreshBridgeIfOlder } from "./bridge-refresh.js";
import { FirstRun, defaultFirstRunEnv, installFirstRun } from "./first-run.js";

export { createPluginOSServer } from "./server.js";
export {
  WebSocketPluginBridge,
  WebSocketPluginBridge as PluginOSWebSocketServer,
} from "./WebSocketPluginBridge.js";
export type { IPluginBridge, BridgeStatus, FileInfo } from "@pluginos/shared";

export function parsePortRange(raw: string | undefined): [number, number] {
  const m = /^(\d{2,5})-(\d{2,5})$/.exec(raw ?? "");
  if (!m) return [9500, 9510];
  const min = Number(m[1]);
  const max = Number(m[2]);
  return min <= max ? [min, max] : [9500, 9510];
}

async function main(): Promise<void> {
  const version = getPackageVersion();
  const controlPort = controlPortFromEnv();
  const stateDir = stateDirV1();
  const portRange = parsePortRange(process.env.PLUGINOS_PORT_RANGE);

  // First-run guidance for "No plugin connected". The spawning integration
  // tests set PLUGINOS_NO_BRIDGE_REFRESH=1 to leave the real machine alone:
  // there it never opens Finder or File Explorer.
  const firstRunEnv = defaultFirstRunEnv(version);
  if (process.env.PLUGINOS_NO_BRIDGE_REFRESH === "1") {
    delete firstRunEnv.reveal;
    delete firstRunEnv.installBridge;
  }
  const firstRun = new FirstRun(firstRunEnv);
  installFirstRun(firstRun);
  // One-file installer (.mcpb): put the Figma plugin files in place and show
  // manifest.json, so importing it in Figma is the obvious next step.
  void firstRun.installOnFirstStart().then((r) => {
    if (r === "installed") console.error("[pluginos] Installed the Figma plugin files.");
    if (r === "failed") console.error("[pluginos] Could not install the Figma plugin files.");
  });

  let managerRef: LinkManager | null = null;
  const shimServer = createShimServer(
    () => (managerRef ? managerRef.waitForLink(LINK_WAIT_MS) : Promise.resolve(null)),
    version,
    () => managerRef?.blockedReason() ?? null
  );

  // This shim's session identity: stable across relinks and handovers.
  const sessionId = randomUUID();
  // Sessions handed to us by a handover, for the daemon we are about to start.
  let carriedSessions: HandoverState["sessions"] = [];
  let carriedPlans: NonNullable<HandoverState["plans"]> = [];

  const manager = new LinkManager({
    decideRole: () => decideRole({ controlPort }),
    connectLink: (port) =>
      connectDaemonLink(port, version, {
        sessionId,
        targetFileId: managerRef?.knownTarget(),
        targetFileName: managerRef?.knownTargetName(),
        elicit: (params) => shimServer.elicitInput(params, { timeout: ELICIT_SHIM_TIMEOUT_MS }),
      }),
    startDaemon: async () => {
      const started = await runDaemon({
        controlPort,
        portRange,
        stateDir,
        importSessions: carriedSessions,
        importPlans: carriedPlans,
      });
      if (!("mode" in started)) {
        carriedSessions = [];
        carriedPlans = [];
        // Keep an imported bridge plugin current (never creates the folder,
        // never downgrades, never throws). PLUGINOS_NO_BRIDGE_REFRESH=1 turns
        // it off (the spawning integration tests use it to keep their
        // version overrides out of the real ~/.pluginos).
        if (process.env.PLUGINOS_NO_BRIDGE_REFRESH !== "1") void refreshBridgeIfOlder();
      }
      return started;
    },
    importState: (sessions, plans) => {
      carriedSessions = sessions;
      carriedPlans = plans ?? [];
    },
    onRelink: () => {
      void shimServer.sendToolListChanged().catch(() => {});
    },
    onReleased: () => {
      console.error("[shim] stdio closed and daemon role handed over; exiting.");
      process.exit(0);
    },
  });
  managerRef = manager;

  shimServer.oninitialized = () => {
    const client = shimServer.getClientVersion();
    const label = sessionLabel(client?.name, detectHostApp());
    const elicits = shimServer.getClientCapabilities()?.elicitation !== undefined;
    manager.setSessionInfo(createSessionLabelUpdate(label, elicits));
  };

  const stdio = new StdioServerTransport();
  await shimServer.connect(stdio);
  shimServer.onclose = () => {
    void manager.handleStdioClosed().then((verdict) => {
      if (verdict === "exit") process.exit(0);
      console.error("[shim] stdio closed; lingering to serve attached agents.");
    });
  };
  await manager.start();
  const blocked = blockedMessage(manager.blockedReason());
  if (blocked) {
    console.error(`${blocked} Re-checking every 30 s.`);
    return;
  }
  console.error(
    manager.isHosting()
      ? "PluginOS session layer running on stdio (hosting daemon)"
      : manager.isLinked()
        ? "PluginOS session layer running on stdio (attached to daemon)"
        : "PluginOS session layer running on stdio (no daemon link yet — retrying in background)"
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
