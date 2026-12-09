import { PLUGINOS_PROTOCOL } from "@pluginos/shared";

// Shim <-> daemon attach protocol. agentProtocol is deliberately decoupled
// from the package semver: it gates only this framing. v2 adds `protocol`
// (the shared PluginOS protocol; same protocol → attach whatever the package
// versions) and `packageVersion` to both hellos.

export const AGENT_PROTOCOL_VERSION = 2;
export const AGENT_PATH = "/agent";
export const HANDSHAKE_TIMEOUT_MS = 2000;

export interface AgentHello {
  type: "AGENT_HELLO";
  agentProtocol: number;
  protocol: number;
  packageVersion: string;
  shimVersion: string;
  sessionLabel?: string;
}

export interface DaemonHello {
  type: "DAEMON_HELLO";
  agentProtocol: number;
  protocol: number;
  packageVersion: string;
  serverVersion: string;
}

export interface McpFrame {
  type: "mcp";
  payload: unknown;
}

/** Daemon → newest shim, sent only at an idle moment. */
export interface HandoverOffer {
  type: "HANDOVER_OFFER";
}

/** Daemon → offered shim, right after the offer: the state the new daemon
 *  must carry over (sessions only for now; Task 5 fills it). */
export interface HandoverState {
  type: "HANDOVER_STATE";
  sessions: Array<{ sessionId: string; label: string; targetFileId: string | null }>;
}

/** Offered shim → daemon: acknowledges HANDOVER_STATE; the old daemon then
 *  releases its listeners so the shim can bind them. */
export interface HandoverDone {
  type: "HANDOVER_DONE";
}

export type HandoverMessage = HandoverOffer | HandoverState | HandoverDone;

export type AgentMessage = AgentHello | DaemonHello | McpFrame | HandoverMessage;

export function createAgentHello(shimVersion: string, sessionLabel?: string): AgentHello {
  const hello: AgentHello = {
    type: "AGENT_HELLO",
    agentProtocol: AGENT_PROTOCOL_VERSION,
    protocol: PLUGINOS_PROTOCOL,
    packageVersion: shimVersion,
    shimVersion,
  };
  if (sessionLabel !== undefined) hello.sessionLabel = sessionLabel;
  return hello;
}

export function createDaemonHello(serverVersion: string): DaemonHello {
  return {
    type: "DAEMON_HELLO",
    agentProtocol: AGENT_PROTOCOL_VERSION,
    protocol: PLUGINOS_PROTOCOL,
    packageVersion: serverVersion,
    serverVersion,
  };
}

export function createMcpFrame(payload: unknown): McpFrame {
  return { type: "mcp", payload };
}

export function parseAgentMessage(raw: string): AgentMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const msg = parsed as {
    type?: unknown;
    payload?: unknown;
    agentProtocol?: unknown;
    protocol?: unknown;
    packageVersion?: unknown;
    shimVersion?: unknown;
    serverVersion?: unknown;
    sessionLabel?: unknown;
    sessions?: unknown;
  };
  if (msg.type === "AGENT_HELLO") {
    if (
      typeof msg.agentProtocol === "number" &&
      typeof msg.protocol === "number" &&
      typeof msg.packageVersion === "string" &&
      typeof msg.shimVersion === "string" &&
      (msg.sessionLabel === undefined || typeof msg.sessionLabel === "string")
    ) {
      return parsed as AgentHello;
    }
    return null;
  }
  if (msg.type === "DAEMON_HELLO") {
    if (
      typeof msg.agentProtocol === "number" &&
      typeof msg.protocol === "number" &&
      typeof msg.packageVersion === "string" &&
      typeof msg.serverVersion === "string"
    ) {
      return parsed as DaemonHello;
    }
    return null;
  }
  if (msg.type === "HANDOVER_OFFER" || msg.type === "HANDOVER_DONE") {
    return { type: msg.type };
  }
  if (msg.type === "HANDOVER_STATE") {
    if (Array.isArray(msg.sessions) && msg.sessions.every(isHandoverSession)) {
      return { type: "HANDOVER_STATE", sessions: msg.sessions as HandoverState["sessions"] };
    }
    return null;
  }
  if (msg.type === "mcp" && msg.payload !== undefined) {
    return parsed as McpFrame;
  }
  return null;
}

function isHandoverSession(x: unknown): boolean {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.sessionId === "string" &&
    typeof o.label === "string" &&
    (o.targetFileId === null || typeof o.targetFileId === "string")
  );
}
