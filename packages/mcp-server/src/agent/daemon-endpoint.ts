import { WebSocketServer, type WebSocket } from "ws";
import { PLUGINOS_PROTOCOL, type IPluginBridge } from "@pluginos/shared";
import type { Diagnosis } from "../diagnose/scan.js";
import { createPluginOSServer } from "../server.js";
import { PlanStore } from "../plans.js";
import { WsJsonRpcTransport } from "./ws-json-rpc-transport.js";
import { isAllowedAgentOrigin, type UpgradeRouter } from "./upgrade-router.js";
import { compareVersions } from "../control/handover.js";
import { SessionRegistry, type Session } from "../sessions/session-registry.js";
import {
  AGENT_PATH,
  AGENT_PROTOCOL_VERSION,
  HANDSHAKE_TIMEOUT_MS,
  createDaemonHello,
  createSessionTargetUpdate,
  parseAgentMessage,
  type AgentHello,
} from "./protocol.js";

/**
 * A target the shim hands back. The name (when the shim knows it) is kept
 * so a duplicate that took the id while we were away is caught; the
 * connection is unknown to this daemon until the file is seen.
 */
function restoreTarget(
  session: Session,
  fileId: string | null,
  fileName: string | null | undefined
): void {
  if (session.targetFileId !== fileId || fileName !== undefined) {
    session.targetFileName = fileId ? (fileName ?? null) : null;
  }
  session.targetFileId = fileId;
  session.targetConnId = null;
}

/** Label for an agent that has not told us who it is (yet). */
const DEFAULT_SESSION_LABEL = "agent";

export interface AttachedAgent {
  socket: WebSocket;
  transport: WsJsonRpcTransport;
  packageVersion: string;
  session: Session;
}

/**
 * Daemon side of /agent: one McpServer instance per attached shim, all
 * sharing the single plugin bridge. Bridge request IDs are minted in this
 * process, so cross-session pending-request collisions are impossible.
 * Each attached agent gets a Session (its own sticky target file); a shim
 * re-attaching with the same sessionId — after a relink or a handover —
 * picks its session back up.
 */
export class AgentEndpoint {
  private wss = new WebSocketServer({ noServer: true });
  private count = 0;
  private onChange: ((n: number) => void) | null = null;
  private agents = new Map<WebSocket, AttachedAgent>();
  private onAttachCb: (() => void) | null = null;

  constructor(
    private bridge: IPluginBridge,
    private serverVersion: string,
    readonly sessions: SessionRegistry = new SessionRegistry(),
    private diagnose?: () => Promise<Diagnosis>,
    /** How long a call waits for a reconnecting target (default 10 s). */
    private targetWaitMs?: number,
    /** The daemon's plan store, shared by every session (bulk-write plans). */
    private plans: PlanStore = new PlanStore()
  ) {
    this.wss.on("connection", (ws: WebSocket) => this.handleConnection(ws));
  }

  register(router: UpgradeRouter): void {
    router.register(AGENT_PATH, this.wss, isAllowedAgentOrigin);
  }

  getCount(): number {
    return this.count;
  }

  onCountChange(cb: (n: number) => void): void {
    this.onChange = cb;
  }

  /** Fired after each agent attaches (the daemon checks for a handover). */
  onAttach(cb: () => void): void {
    this.onAttachCb = cb;
  }

  /** The attached agent with the highest package version, if any. */
  newestAgent(): AttachedAgent | null {
    let best: AttachedAgent | null = null;
    for (const a of this.agents.values()) {
      if (!best || compareVersions(a.packageVersion, best.packageVersion) === 1) best = a;
    }
    return best;
  }

  /** No agent request in flight and every agent write queue drained. */
  isIdle(): boolean {
    if (this.bridge.writesBusy?.()) return false;
    for (const a of this.agents.values()) {
      if (a.transport.inFlight() > 0 || a.socket.bufferedAmount > 0) return false;
    }
    return true;
  }

  private handleConnection(ws: WebSocket): void {
    const timer = setTimeout(() => ws.close(), HANDSHAKE_TIMEOUT_MS);
    ws.once("close", () => clearTimeout(timer));
    ws.once("message", (data: Buffer | string) => {
      clearTimeout(timer);
      const msg = parseAgentMessage(data.toString());
      if (
        msg?.type !== "AGENT_HELLO" ||
        msg.agentProtocol !== AGENT_PROTOCOL_VERSION ||
        msg.protocol !== PLUGINOS_PROTOCOL
      ) {
        ws.close();
        return;
      }
      ws.send(JSON.stringify(createDaemonHello(this.serverVersion)));
      // MUST stay synchronous from here through transport.start(): the
      // shim sends `initialize` as soon as it sees DAEMON_HELLO, and the
      // mcp-frame listener has to be attached before yielding to I/O.
      this.attachAgent(ws, msg);
    });
  }

  private sessionFor(hello: AgentHello): Session {
    const label = hello.sessionLabel ?? DEFAULT_SESSION_LABEL;
    const existing = hello.sessionId ? this.sessions.get(hello.sessionId) : undefined;
    const session = existing ?? this.sessions.create(label, hello.sessionId);
    if (existing && hello.sessionLabel !== undefined) existing.label = hello.sessionLabel;
    // The shim owns its target and its value is newer than any handover
    // import. Restored as-is: if that file is not open the call waits for it
    // and then errors rather than binding to whatever is connected.
    if (hello.targetFileId !== undefined) {
      restoreTarget(session, hello.targetFileId, hello.targetFileName);
    }
    return session;
  }

  private attachAgent(ws: WebSocket, hello: AgentHello): void {
    const session = this.sessionFor(hello);
    const server = createPluginOSServer(this.bridge, session, this.sessions, {
      getAgentCount: () => this.count,
      diagnose: this.diagnose,
      targetWaitMs: this.targetWaitMs,
      plans: this.plans,
    });
    const transport = new WsJsonRpcTransport(ws);
    transport.onControl = (msg) => {
      if (msg.type === "SESSION_LABEL") {
        session.label = msg.label;
        session.clientSupportsElicitation = msg.clientSupportsElicitation;
        if (msg.targetFileId !== undefined) {
          restoreTarget(session, msg.targetFileId, msg.targetFileName);
        }
      }
    };
    const sendTarget = (fileId: string | null, fileName: string | null = null): void => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(createSessionTargetUpdate(fileId, fileName)));
      }
    };
    const unsubscribe = this.sessions.onTargetChange(session.id, sendTarget);
    // A reclaimed (e.g. imported) target the shim did not send: tell it.
    if (hello.targetFileId === undefined && session.targetFileId !== null) {
      sendTarget(session.targetFileId, session.targetFileName ?? null);
    }
    this.agents.set(ws, { socket: ws, transport, packageVersion: hello.packageVersion, session });
    this.count += 1;
    this.onChange?.(this.count);
    ws.on("close", () => {
      this.agents.delete(ws);
      this.count -= 1;
      this.onChange?.(this.count);
      unsubscribe();
      // A quick relink may already hold the same session on a new socket.
      const stillAttached = [...this.agents.values()].some((a) => a.session === session);
      if (!stillAttached) this.sessions.remove(session.id);
      void server.close();
    });
    // Protocol.connect() reaches transport.start() synchronously.
    void server.connect(transport).catch(() => ws.close());
    this.onAttachCb?.();
  }

  /**
   * Handover drain: close each agent's socket as soon as it has nothing in
   * flight (so its shim re-links to the new daemon), keep serving the busy
   * ones until their calls are answered, and give up waiting after maxMs.
   * Idle check and close happen in the same tick, so no request is cut.
   */
  async drain(maxMs: number, pollMs = 50): Promise<void> {
    const released = new Set<WebSocket>();
    const deadline = Date.now() + maxMs;
    for (;;) {
      for (const a of this.agents.values()) {
        if (released.has(a.socket)) continue;
        if (a.transport.inFlight() === 0 && a.socket.bufferedAmount === 0) {
          released.add(a.socket);
          a.socket.close(); // graceful: flushes anything queued first
        }
      }
      const pending = [...this.agents.keys()].some((ws) => !released.has(ws));
      if (!pending || Date.now() >= deadline) return;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  async close(): Promise<void> {
    // terminate() (not close()): covers pre-handshake sockets and guarantees wss.close() drains promptly
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
