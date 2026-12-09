import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { WebSocket } from "ws";
import { createMcpFrame, parseAgentMessage, type ControlMessage } from "./protocol.js";

/**
 * MCP Transport over a ws socket carrying {type:"mcp",payload} frames.
 * Symmetric: used by the daemon (server-accepted socket) and the shim
 * (client socket). The attach handshake happens BEFORE this transport is
 * constructed. Afterwards, handover and session-label frames go to
 * `onControl`; anything else
 * that is not an mcp frame is ignored.
 */
export class WsJsonRpcTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  onControl?: (message: ControlMessage) => void;

  private closed = false;
  /** Ids of peer requests we have received but not yet answered. */
  private pendingInbound = new Set<string | number>();

  constructor(private socket: WebSocket) {}

  private fireClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }

  async start(): Promise<void> {
    this.socket.on("message", (data: Buffer | string) => {
      const msg = parseAgentMessage(data.toString());
      if (msg?.type === "mcp") {
        const payload = msg.payload as JSONRPCMessage & {
          id?: string | number;
          method?: unknown;
          params?: { requestId?: unknown };
        };
        if (payload.method !== undefined && payload.id !== undefined) {
          this.pendingInbound.add(payload.id);
        } else if (payload.method === "notifications/cancelled") {
          // The SDK sends no response for a cancelled request; without this
          // the id would pin isIdle() false and block every handover.
          const id = payload.params?.requestId;
          if (typeof id === "string" || typeof id === "number") this.pendingInbound.delete(id);
        }
        this.onmessage?.(payload);
      } else if (
        msg?.type === "HANDOVER_OFFER" ||
        msg?.type === "HANDOVER_STATE" ||
        msg?.type === "HANDOVER_DONE" ||
        msg?.type === "SESSION_LABEL" ||
        msg?.type === "SESSION_TARGET"
      ) {
        this.onControl?.(msg);
      }
    });
    this.socket.on("close", () => this.fireClose());
    this.socket.on("error", (err: Error) => this.onerror?.(err));
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const m = message as { id?: string | number; method?: unknown };
    if (m.method === undefined && m.id !== undefined) this.pendingInbound.delete(m.id);
    this.socket.send(JSON.stringify(createMcpFrame(message)));
  }

  /** Requests received from the peer that have not been answered yet. */
  inFlight(): number {
    return this.pendingInbound.size;
  }

  async close(): Promise<void> {
    try {
      this.socket.close();
    } catch {
      // socket may already be closed
    }
    this.fireClose();
  }
}
