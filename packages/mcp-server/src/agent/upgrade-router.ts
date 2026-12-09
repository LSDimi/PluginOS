import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocketServer } from "ws";
import { AGENT_PATH } from "./protocol.js";

/** Plugin route ("/"): the Figma plugin iframe (origin "null" or figma.com). */
export function isAllowedOrigin(origin: string | undefined): boolean {
  return (
    !origin ||
    origin === "null" ||
    origin.startsWith("https://www.figma.com") ||
    origin.startsWith("https://figma.com")
  );
}

/**
 * Agent route ("/agent"): only the shim's Node WebSocket client, which sends
 * no Origin header. Any Origin means a browser page (even a sandboxed iframe
 * reports "null"), and a page must never reach execute_figma.
 */
export function isAllowedAgentOrigin(origin: string | undefined): boolean {
  return origin === undefined;
}

export type OriginPolicy = (origin: string | undefined) => boolean;

/** Pathname without URL parsing — new URL() throws on hostile request targets. */
export function extractPathname(rawUrl: string | undefined): string {
  return (rawUrl ?? "/").split("?")[0];
}

/**
 * Owns the single 'upgrade' listener on the HTTP server and routes
 * connections by pathname to registered WebSocketServers (noServer mode).
 * Two WebSocketServers constructed with {server} would each try to handle
 * every upgrade — this router is the only safe way to host both the plugin
 * socket ("/") and the agent socket ("/agent") on one port.
 */
export class UpgradeRouter {
  private routes = new Map<string, { wss: WebSocketServer; allowOrigin: OriginPolicy }>();

  constructor(httpServer: Server) {
    httpServer.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const pathname = extractPathname(req.url);
      const route = this.routes.get(pathname);
      if (!route || !route.allowOrigin(req.headers.origin)) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      const { wss } = route;
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    });
  }

  /** The agent path defaults to the no-Origin policy, every other path to the plugin allowlist. */
  register(
    path: string,
    wss: WebSocketServer,
    allowOrigin: OriginPolicy = path === AGENT_PATH ? isAllowedAgentOrigin : isAllowedOrigin
  ): void {
    this.routes.set(path, { wss, allowOrigin });
  }
}
