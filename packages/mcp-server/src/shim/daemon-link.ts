import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { WsJsonRpcTransport } from "../agent/ws-json-rpc-transport.js";
import {
  AGENT_PATH,
  HANDSHAKE_TIMEOUT_MS,
  createAgentHello,
  parseAgentMessage,
} from "../agent/protocol.js";
import type { DaemonHello, HandoverMessage } from "../agent/protocol.js";

export interface DaemonLink {
  client: Client;
  serverVersion: string;
  onClose(cb: () => void): void;
  /** Handover frames from the daemon. Frames that arrive before a handler is
   *  set are buffered and replayed to it. */
  onControl?(cb: (msg: HandoverMessage) => void): void;
  /** Send a handover frame to the daemon. */
  sendControl?(msg: HandoverMessage): void;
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

export async function connectDaemonLink(port: number, shimVersion: string): Promise<DaemonLink> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`);
  await awaitOpen(socket, HANDSHAKE_TIMEOUT_MS);
  socket.send(JSON.stringify(createAgentHello(shimVersion)));
  const hello = await awaitDaemonHello(socket, HANDSHAKE_TIMEOUT_MS);

  const client = new Client({ name: "pluginos-shim", version: shimVersion });
  const transport = new WsJsonRpcTransport(socket);
  // The daemon may offer a handover as soon as we attach — before the
  // caller has wired a handler — so buffer until one is set.
  const early: HandoverMessage[] = [];
  let controlHandler: ((msg: HandoverMessage) => void) | null = null;
  transport.onControl = (msg) => {
    if (controlHandler) controlHandler(msg);
    else early.push(msg);
  };
  await client.connect(transport);

  return {
    client,
    serverVersion: hello.serverVersion,
    onControl(cb: (msg: HandoverMessage) => void): void {
      controlHandler = cb;
      for (const msg of early.splice(0)) cb(msg);
    },
    sendControl(msg: HandoverMessage): void {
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
