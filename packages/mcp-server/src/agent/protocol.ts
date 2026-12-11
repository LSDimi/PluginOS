import { PLUGINOS_PROTOCOL, type PlanPayload } from "@pluginos/shared";

// Shim <-> daemon attach protocol. agentProtocol is deliberately decoupled
// from the package semver: it gates only this framing. v2 adds `protocol`
// (the shared PluginOS protocol; same protocol → attach whatever the package
// versions) and `packageVersion` to both hellos. Optional additions that an
// older v2 peer safely ignores: `sessionId` on AGENT_HELLO and the
// SESSION_LABEL frame.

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
  /** Stable for the shim's lifetime: re-attaching (relink, handover) with the
   *  same id keeps the session's sticky target. */
  sessionId?: string;
  /** The shim's last known target for this session (it is the durable owner):
   *  restored before the first call. Absent = the shim never heard one. */
  targetFileId?: string | null;
  /** The target's name as last announced (its identity check, see Session). */
  targetFileName?: string | null;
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

/** A bulk-write plan awaiting its apply (see plans.ts). */
export interface HandoverPlan {
  id: string;
  sessionId: string;
  fileId: string;
  /** The file's name when planned: the apply's identity check (a duplicate
   *  that inherits the id under another name gets nothing). */
  fileName: string | null;
  /** Bridge connection the plan was made on; meaningless after a handover
   *  (the new daemon numbers its own connections), so exported as null. */
  connId?: number | null;
  op: string;
  params: Record<string, unknown>;
  plan: PlanPayload;
  /** Epoch ms: a plan keeps its age across a handover. */
  createdAt: number;
}

/** Daemon → offered shim, right after the offer: the state the new daemon
 *  must carry over (sessions, and the plans awaiting an apply). */
export interface HandoverState {
  type: "HANDOVER_STATE";
  sessions: Array<{
    sessionId: string;
    label: string;
    targetFileId: string | null;
    /** Optional: absent from older peers. */
    targetFileName?: string | null;
  }>;
  /** Optional: absent from older peers. Validated entry by entry on import. */
  plans?: HandoverPlan[];
}

/** Offered shim → daemon: acknowledges HANDOVER_STATE; the old daemon then
 *  releases its listeners so the shim can bind them. */
export interface HandoverDone {
  type: "HANDOVER_DONE";
}

export type HandoverMessage = HandoverOffer | HandoverState | HandoverDone;

/** Shim → daemon, once the client's `initialize` is known (and again on each
 *  new link): the session's label and whether the client can be asked to
 *  pick a file (MCP elicitation). */
export interface SessionLabelUpdate {
  type: "SESSION_LABEL";
  label: string;
  clientSupportsElicitation: boolean;
  /** As on AGENT_HELLO: the shim's last known target, newer than any import. */
  targetFileId?: string | null;
  targetFileName?: string | null;
}

/** Daemon → shim whenever this session's target changes; the shim keeps the
 *  last value and hands it back on every (re)attach. */
export interface SessionTargetUpdate {
  type: "SESSION_TARGET";
  fileId: string | null;
  /** The target's name when it was chosen; older daemons leave it out. */
  fileName?: string | null;
}

export type ControlMessage = HandoverMessage | SessionLabelUpdate | SessionTargetUpdate;

export type AgentMessage = AgentHello | DaemonHello | McpFrame | ControlMessage;

/** Session ids are shim-chosen; keep them short and printable. */
export const MAX_SESSION_ID_LENGTH = 128;

export function createAgentHello(
  shimVersion: string,
  sessionLabel?: string,
  sessionId?: string,
  targetFileId?: string | null,
  targetFileName?: string | null
): AgentHello {
  const hello: AgentHello = {
    type: "AGENT_HELLO",
    agentProtocol: AGENT_PROTOCOL_VERSION,
    protocol: PLUGINOS_PROTOCOL,
    packageVersion: shimVersion,
    shimVersion,
  };
  if (sessionLabel !== undefined) hello.sessionLabel = sessionLabel;
  if (sessionId !== undefined) hello.sessionId = sessionId;
  if (targetFileId !== undefined) hello.targetFileId = targetFileId;
  if (targetFileId && targetFileName !== undefined) hello.targetFileName = targetFileName;
  return hello;
}

export function createSessionTargetUpdate(
  fileId: string | null,
  fileName?: string | null
): SessionTargetUpdate {
  const update: SessionTargetUpdate = { type: "SESSION_TARGET", fileId };
  if (fileId && fileName !== undefined) update.fileName = fileName;
  return update;
}

function isTargetField(x: unknown): boolean {
  return x === undefined || x === null || (typeof x === "string" && x.length > 0);
}

/** File names may be empty strings ("Untitled" is the plugin's job). */
function isNameField(x: unknown): boolean {
  return x === undefined || x === null || typeof x === "string";
}

export function createSessionLabelUpdate(
  label: string,
  clientSupportsElicitation: boolean
): SessionLabelUpdate {
  return { type: "SESSION_LABEL", label, clientSupportsElicitation };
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
    sessionId?: unknown;
    sessions?: unknown;
    plans?: unknown;
    label?: unknown;
    clientSupportsElicitation?: unknown;
    targetFileId?: unknown;
    targetFileName?: unknown;
    fileId?: unknown;
    fileName?: unknown;
  };
  if (msg.type === "AGENT_HELLO") {
    if (
      typeof msg.agentProtocol === "number" &&
      typeof msg.protocol === "number" &&
      typeof msg.packageVersion === "string" &&
      typeof msg.shimVersion === "string" &&
      (msg.sessionLabel === undefined || typeof msg.sessionLabel === "string") &&
      (msg.sessionId === undefined ||
        (typeof msg.sessionId === "string" &&
          msg.sessionId.length > 0 &&
          msg.sessionId.length <= MAX_SESSION_ID_LENGTH)) &&
      isTargetField(msg.targetFileId) &&
      isNameField(msg.targetFileName)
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
      const state: HandoverState = {
        type: "HANDOVER_STATE",
        sessions: msg.sessions as HandoverState["sessions"],
      };
      // Plans are best effort: a malformed list loses the plans, not the handover.
      if (Array.isArray(msg.plans)) state.plans = msg.plans as HandoverPlan[];
      return state;
    }
    return null;
  }
  if (msg.type === "SESSION_LABEL") {
    if (
      typeof msg.label === "string" &&
      typeof msg.clientSupportsElicitation === "boolean" &&
      isTargetField(msg.targetFileId) &&
      isNameField(msg.targetFileName)
    ) {
      const update = createSessionLabelUpdate(msg.label, msg.clientSupportsElicitation);
      if (msg.targetFileId !== undefined) update.targetFileId = msg.targetFileId as string | null;
      if (msg.targetFileName !== undefined) {
        update.targetFileName = msg.targetFileName as string | null;
      }
      return update;
    }
    return null;
  }
  if (msg.type === "SESSION_TARGET") {
    if (
      (msg.fileId === null || (typeof msg.fileId === "string" && msg.fileId.length > 0)) &&
      isNameField(msg.fileName)
    ) {
      return createSessionTargetUpdate(
        msg.fileId as string | null,
        msg.fileName as string | null | undefined
      );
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
    (o.targetFileId === null || typeof o.targetFileId === "string") &&
    isNameField(o.targetFileName)
  );
}
