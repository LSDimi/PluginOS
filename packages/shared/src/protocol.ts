// --- Message types: MCP Server → Plugin ---

/** The MCP session a request comes from. */
export interface SessionContext {
  id: string;
  label: string;
}

export interface RunOperationMessage {
  id: string;
  type: "run_operation";
  operation: string;
  params: Record<string, unknown>;
  session: SessionContext;
  checkpoints: boolean;
  /** Set when the daemon wants PROGRESS frames for this request. Absent from beta.3 daemons. */
  progress?: boolean;
}

export interface ExecuteMessage {
  id: string;
  type: "execute";
  code: string;
  timeout: number;
  session: SessionContext;
  checkpoints: boolean;
  readOnly: boolean;
  /** Set when the daemon wants PROGRESS frames for this request. Absent from beta.3 daemons. */
  progress?: boolean;
}

/** A bridge request's idle window: it fails only after this long with neither a result nor a PROGRESS. */
export const IDLE_TIMEOUT_MS = 60000;

/**
 * Server -> plugin: the caller gave up on request `id`. The plugin skips the
 * op if it has not started, else lets it see `ctx.isCancelled()`; it still
 * sends a result (with `cancelled: true`). Plugins before 1.0-beta.4 ignore it.
 */
export interface CancelMessage {
  type: "CANCEL";
  id: string;
}

// --- Message types: Plugin → MCP Server ---

/**
 * Plugin -> server: request `id` is still working. Sent only when the request
 * carried `progress: true`, at most once per 500 ms. Each one resets the
 * request's idle timeout.
 */
export interface ProgressMessage {
  type: "PROGRESS";
  id: string;
  done: number;
  total?: number;
  message?: string;
}

export interface ResultMessage {
  id: string;
  type: "result";
  success: boolean;
  result?: unknown;
  error?: string;
  /**
   * execute_figma only: journal fields (`journal_entry`, `_hint`,
   * `journal_error`) sent beside `result` so the script's value is never
   * reshaped (Ruling 17).
   */
  meta?: Record<string, unknown>;
  /** Added by the daemon's write queue (never by the plugin): another session wrote to this file recently. */
  queueNote?: string;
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
  /** Capabilities of this plugin build, e.g. "safe-writes". Absent from pre-1.0-beta.3 plugins. */
  features?: string[];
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
  /**
   * Absolute path of the installed bridge manifest on the server's machine,
   * for the plugin's update screen. Absent from older daemons.
   */
  manifestPath?: string;
  /** The server's `process.platform` (the update screen shows a Finder tip on "darwin"). Absent from older daemons. */
  platform?: string;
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

/**
 * Who is attached to the daemon, sent to each file's socket (targetsThisFile
 * is computed per file). `activity` is the running op's name, else "idle".
 * Older plugin builds ignore the unknown type.
 */
export interface SessionsMessage {
  type: "SESSIONS";
  sessions: Array<{ label: string; targetsThisFile: boolean; activity: string | null }>;
  lastEdit: { label: string; at: string; revertable: boolean } | null;
}

/**
 * Panel telemetry around a run_operation / execute_figma request, sent to the
 * target file's socket only. Never carries the user's params or code.
 * Older plugin UIs already handle both; unknown types are ignored.
 */
export interface OpStartMessage {
  type: "OP_START";
  op: string;
  label: string;
  params: Record<string, never>;
}

export interface OpEndMessage {
  type: "OP_END";
  op: string;
  status: "ok" | "error";
  durationMs: number;
  error?: string;
}

export type ServerToPluginMessage =
  | RunOperationMessage
  | ExecuteMessage
  | ServerHello
  | RestampMessage
  | PingMessage
  | ErrorMessage
  | SessionsMessage
  | OpStartMessage
  | OpEndMessage
  | CancelMessage;
export type PluginToServerMessage =
  | ResultMessage
  | StatusMessage
  | RestampedMessage
  | PongMessage
  | ProgressMessage;
export type ProtocolMessage = ServerToPluginMessage | PluginToServerMessage;

// --- Factories ---

let counter = 0;

const DEFAULT_SESSION: SessionContext = { id: "default", label: "Claude" };

export function createRunOperationMessage(
  operation: string,
  params: Record<string, unknown>,
  session: SessionContext = DEFAULT_SESSION,
  checkpoints: boolean = true
): RunOperationMessage {
  return {
    id: `req_${++counter}_${Date.now()}`,
    type: "run_operation",
    operation,
    params,
    session,
    checkpoints,
  };
}

export function createExecuteMessage(
  code: string,
  timeout: number = 5000,
  session: SessionContext = DEFAULT_SESSION,
  checkpoints: boolean = true,
  readOnly: boolean = false
): ExecuteMessage {
  return {
    id: `req_${++counter}_${Date.now()}`,
    type: "execute",
    code,
    timeout,
    session,
    checkpoints,
    readOnly,
  };
}

export function createCancelMessage(id: string): CancelMessage {
  return { type: "CANCEL", id };
}

export function createProgressMessage(
  id: string,
  done: number,
  total?: number,
  message?: string
): ProgressMessage {
  const m: ProgressMessage = { type: "PROGRESS", id, done };
  if (total !== undefined) m.total = total;
  if (message !== undefined) m.message = message;
  return m;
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
