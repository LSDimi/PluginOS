import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  ElicitRequestSchema,
  type ElicitRequest,
  type ElicitResult,
} from "@modelcontextprotocol/sdk/types.js";
import { WsJsonRpcTransport } from "../agent/ws-json-rpc-transport.js";
import {
  AGENT_PATH,
  HANDSHAKE_TIMEOUT_MS,
  createAgentHello,
  parseAgentMessage,
} from "../agent/protocol.js";
import type {
  ControlMessage,
  DaemonHello,
  HandoverMessage,
  SessionTargetUpdate,
} from "../agent/protocol.js";

/** Shim hop of a file-choice elicitation; shorter than the daemon hop
 *  (ELICIT_DAEMON_TIMEOUT_MS in server.ts) so a slow pick is not dropped. */
export const ELICIT_SHIM_TIMEOUT_MS = 570_000;

/** Forwards a daemon elicitation to the real client (the shim owns that session). */
export type ElicitForwarder = (params: ElicitRequest["params"]) => Promise<ElicitResult>;

export interface DaemonLink {
  client: Client;
  serverVersion: string;
  onClose(cb: () => void): void;
  /** Handover and session-target frames from the daemon. Frames that arrive
   *  before a handler is set are buffered and replayed to it. */
  onControl?(cb: (msg: HandoverMessage | SessionTargetUpdate) => void): void;
  /** Send a handover or session-label frame to the daemon. */
  sendControl?(msg: ControlMessage): void;
  close(): Promise<void>;
}

function awaitOpen(socket: WebSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onOpen = (): void => {
      clearTimeout(timer);
      socket.off("error", onError);
      resolve();
    };
    const onError = (err: Error): void => {
      clearTimeout(timer);
      socket.off("open", onOpen);
      reject(err);
    };
    const timer = setTimeout(() => {
      socket.off("open", onOpen);
      socket.off("error", onError);
      socket.terminate();
      reject(new Error("agent socket open timeout"));
    }, timeoutMs);
    socket.once("open", onOpen);
    socket.once("error", onError);
  });
}

// Exported for testing: this phase owns its own message/error listeners and
// removes them on every settle path so a later error (e.g. the daemon
// dropping the socket right after open) rejects immediately instead of
// waiting out the full handshake timeout.
export function awaitDaemonHello(socket: WebSocket, timeoutMs: number): Promise<DaemonHello> {
  return new Promise((resolve, reject) => {
    const settle = (): void => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      socket.off("error", onError);
    };
    // once(): the hello listener must be consumed before the transport
    // attaches its own message listener.
    const onMessage = (data: Buffer | string): void => {
      settle();
      const msg = parseAgentMessage(data.toString());
      if (msg?.type === "DAEMON_HELLO") {
        resolve(msg);
      } else {
        socket.close();
        reject(new Error("expected DAEMON_HELLO"));
      }
    };
    const onError = (err: Error): void => {
      settle();
      reject(err);
    };
    const timer = setTimeout(() => {
      settle();
      socket.close();
      reject(new Error("DAEMON_HELLO timeout"));
    }, timeoutMs);
    socket.once("message", onMessage);
    socket.once("error", onError);
  });
}

/**
 * The shim's MCP client towards the daemon. It always declares elicitation:
 * whether the real client can answer is the daemon's call (it only asks
 * sessions that reported `clientSupportsElicitation`), and requests are
 * passed through to the real client by `elicit`. Without a forwarder the
 * answer is "decline".
 */
export function createLinkClient(shimVersion: string, elicit?: ElicitForwarder): Client {
  const client = new Client(
    { name: "pluginos-shim", version: shimVersion },
    { capabilities: { elicitation: {} } }
  );
  client.setRequestHandler(ElicitRequestSchema, async (req) =>
    elicit ? await elicit(req.params) : { action: "decline" as const }
  );
  return client;
}

export interface DaemonLinkOptions {
  /** Stable id for this shim's session (survives relinks and handovers). */
  sessionId?: string;
  /** The shim's last known target (undefined = never heard one). */
  targetFileId?: string | null;
  /** That target's name, when the daemon announced one. */
  targetFileName?: string | null;
  elicit?: ElicitForwarder;
}

export async function connectDaemonLink(
  port: number,
  shimVersion: string,
  opts: DaemonLinkOptions = {}
): Promise<DaemonLink> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`);
  await awaitOpen(socket, HANDSHAKE_TIMEOUT_MS);
  socket.send(
    JSON.stringify(
      createAgentHello(
        shimVersion,
        undefined,
        opts.sessionId,
        opts.targetFileId,
        opts.targetFileName
      )
    )
  );
  const hello = await awaitDaemonHello(socket, HANDSHAKE_TIMEOUT_MS);

  const client = createLinkClient(shimVersion, opts.elicit);
  const transport = new WsJsonRpcTransport(socket);
  // The daemon may offer a handover as soon as we attach — before the
  // caller has wired a handler — so buffer until one is set.
  const early: Array<HandoverMessage | SessionTargetUpdate> = [];
  let controlHandler: ((msg: HandoverMessage | SessionTargetUpdate) => void) | null = null;
  transport.onControl = (msg) => {
    if (msg.type === "SESSION_LABEL") return; // daemon-bound only
    if (controlHandler) controlHandler(msg);
    else early.push(msg);
  };
  await client.connect(transport);

  return {
    client,
    serverVersion: hello.serverVersion,
    onControl(cb: (msg: HandoverMessage | SessionTargetUpdate) => void): void {
      controlHandler = cb;
      for (const msg of early.splice(0)) cb(msg);
    },
    sendControl(msg: ControlMessage): void {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
    },
    onClose(cb: () => void): void {
      socket.on("close", cb);
    },
    async close(): Promise<void> {
      await client.close();
    },
  };
}
