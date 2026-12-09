// --- Message types: MCP Server → Plugin ---

export interface RunOperationMessage {
  id: string;
  type: "run_operation";
  operation: string;
  params: Record<string, unknown>;
  fileKey?: string;
}

export interface ExecuteMessage {
  id: string;
  type: "execute";
  code: string;
  timeout: number;
  fileKey?: string;
}

// --- Message types: Plugin → MCP Server ---

export interface ResultMessage {
  id: string;
  type: "result";
  success: boolean;
  result?: unknown;
  error?: string;
}

export type EditorType = "figma" | "figjam" | "slides" | "buzz" | "dev";

export interface StatusMessage {
  type: "status";
  fileId: string;
  fileName: string;
  currentPage: string;
  editorType: EditorType;
  visibility: "visible" | "hidden";
  lastUserActivityAt: number;
  rest_configured?: boolean;
}

export interface RestampedMessage {
  type: "restamped";
  oldId: string;
  newId: string;
}

// --- Protocol v1 ---

export const PLUGINOS_PROTOCOL = 1;
export const PLUGINOS_PRODUCT = "pluginos";

export interface DiscoveryInfo {
  product: "pluginos";
  protocol: number;
  role: "daemon" | "handover";
  packageVersion: string;
  startedAt: number;
  pluginPort: number | null;
  controlPort: number;
}

export interface ServerHello {
  type: "SERVER_HELLO";
  protocol: number;
  packageVersion: string;
}

export interface RestampMessage {
  type: "restamp";
  reason: "duplicate_id";
}

/** Protocol error the server reports to a plugin (e.g. a status with an empty fileId). */
export interface ErrorMessage {
  type: "error";
  message: string;
}

export interface PingMessage {
  type: "ping";
  t: number;
}

export interface PongMessage {
  type: "pong";
  t: number;
}

export function isDiscoveryInfo(x: unknown): x is DiscoveryInfo {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    o.product === PLUGINOS_PRODUCT &&
    typeof o.protocol === "number" &&
    (o.role === "daemon" || o.role === "handover") &&
    typeof o.packageVersion === "string" &&
    typeof o.startedAt === "number" &&
    (o.pluginPort === null || typeof o.pluginPort === "number") &&
    typeof o.controlPort === "number"
  );
}

export type ServerToPluginMessage =
  | RunOperationMessage
  | ExecuteMessage
  | ServerHello
  | RestampMessage
  | PingMessage
  | ErrorMessage;
export type PluginToServerMessage = ResultMessage | StatusMessage | RestampedMessage | PongMessage;
export type ProtocolMessage = ServerToPluginMessage | PluginToServerMessage;

// --- Factories ---

let counter = 0;

export function createRunOperationMessage(
  operation: string,
  params: Record<string, unknown>
): RunOperationMessage {
  return {
    id: `req_${++counter}_${Date.now()}`,
    type: "run_operation",
    operation,
    params,
  };
}

export function createExecuteMessage(code: string, timeout: number = 5000): ExecuteMessage {
  return {
    id: `req_${++counter}_${Date.now()}`,
    type: "execute",
    code,
    timeout,
  };
}

export function createResultMessage(
  id: string,
  success: boolean,
  result?: unknown,
  error?: string
): ResultMessage {
  return { id, type: "result", success, result, error };
}

export function createStatusMessage(
  fileId: string,
  fileName: string,
  currentPage: string,
  restConfigured?: boolean,
  editorType: EditorType = "figma",
  visibility: "visible" | "hidden" = "visible",
  lastUserActivityAt: number = 0
): StatusMessage {
  return {
    type: "status",
    fileId,
    fileName,
    currentPage,
    editorType,
    visibility,
    lastUserActivityAt,
    rest_configured: restConfigured,
  };
}

export function parseMessage(raw: string): ProtocolMessage | null {
  try {
    const msg = JSON.parse(raw) as ProtocolMessage;
    if (msg && msg.type === "status" && (typeof msg.fileId !== "string" || msg.fileId === "")) {
      return null;
    }
    return msg;
  } catch {
    return null;
  }
}
