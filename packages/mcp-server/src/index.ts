import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { runDaemon } from "./daemon.js";
import { decideRole } from "./role.js";
import { connectDaemonLink } from "./shim/daemon-link.js";
import { createShimServer, LINK_WAIT_MS } from "./shim/passthrough-server.js";
import { LinkManager } from "./shim/link-manager.js";
import { controlPortFromEnv, stateDirV1 } from "./control/paths.js";
import { getPackageVersion } from "./version.js";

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

  let managerRef: LinkManager | null = null;
  const shimServer = createShimServer(
    () => (managerRef ? managerRef.waitForLink(LINK_WAIT_MS) : Promise.resolve(null)),
    version
  );

  const manager = new LinkManager({
    decideRole: () => decideRole({ controlPort }),
    connectLink: (port) => connectDaemonLink(port, version),
    startDaemon: () => runDaemon({ controlPort, portRange, stateDir }),
    onRelink: () => {
      void shimServer.sendToolListChanged().catch(() => {});
    },
  });
  managerRef = manager;

  const stdio = new StdioServerTransport();
  await shimServer.connect(stdio);
  shimServer.onclose = () => {
    void manager.handleStdioClosed().then((verdict) => {
      if (verdict === "exit") process.exit(0);
      console.error("[shim] stdio closed; lingering to serve attached agents.");
    });
  };
  await manager.start();
  const blocked = manager.blockedReason();
  if (blocked?.mode === "foreign") {
    console.error(
      `PluginOS: control port ${blocked.port} is held by something that is not PluginOS; ` +
        "free it or set PLUGINOS_CONTROL_PORT. Re-checking every 30 s."
    );
    return;
  }
  if (blocked?.mode === "incompatible") {
    console.error(
      `PluginOS: a PluginOS ${blocked.info.packageVersion} daemon (protocol ${blocked.info.protocol}) ` +
        `holds the control port; this build speaks protocol ${PLUGINOS_PROTOCOL}. ` +
        "Pin both sessions to the same major version. Re-checking every 30 s."
    );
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
