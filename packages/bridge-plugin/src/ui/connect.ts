/**
 * Connection attempt with a mandatory SERVER_HELLO handshake deadline.
 *
 * A socket that OPENS is not proof of a working PluginOS server: legacy
 * (pre-0.5.0) servers accept WebSocket connections but never send
 * SERVER_HELLO, leaving the UI waiting forever ("stuck in Connecting").
 * This module treats a connection as live only once a SERVER_HELLO arrives
 * within `helloTimeoutMs` of the socket opening — otherwise the socket is
 * closed and the attempt reports failure so the port scan can move on.
 */

/** Minimal structural type so tests can inject a fake socket. */
export interface SocketLike {
  addEventListener(type: string, fn: (e: unknown) => void): void;
  close(): void;
}

export interface ConnectOptions {
  openTimeoutMs: number;
  helloTimeoutMs: number;
}

export interface HelloInfo {
  /** Integer protocol; absent (undefined) in a pre-1.0 hello. */
  protocol: number | undefined;
  packageVersion: string;
  /** Absolute manifest path on the server's machine; absent from older daemons. */
  manifestPath?: string;
  /** The server's process.platform; absent from older daemons. */
  platform?: string;
}

export interface HelloResult {
  socket: SocketLike;
  hello: HelloInfo;
}

/** Reads protocol and package version from a SERVER_HELLO frame. */
export function readHello(msg: {
  protocol?: unknown;
  packageVersion?: unknown;
  version?: unknown;
  manifestPath?: unknown;
  platform?: unknown;
}): HelloInfo {
  const protocol = typeof msg.protocol === "number" ? msg.protocol : undefined;
  // Pre-1.0 servers sent `version` instead of `packageVersion`; it is only
  // read so the mismatch banner can name what is running.
  const packageVersion =
    typeof msg.packageVersion === "string"
      ? msg.packageVersion
      : typeof msg.version === "string"
        ? msg.version
        : "";
  const hello: HelloInfo = { protocol, packageVersion };
  if (typeof msg.manifestPath === "string" && msg.manifestPath !== "") {
    hello.manifestPath = msg.manifestPath;
  }
  if (typeof msg.platform === "string") hello.platform = msg.platform;
  return hello;
}

export function connectWithHello(
  url: string,
  opts: ConnectOptions,
  makeSocket: (url: string) => SocketLike = (u) => new WebSocket(u) as unknown as SocketLike
): Promise<HelloResult | null> {
  return new Promise((resolve) => {
    let socket: SocketLike;
    try {
      socket = makeSocket(url);
    } catch {
      return resolve(null);
    }

    let settled = false;
    let helloTimer: number | null = null;

    const fail = (): void => {
      if (settled) return;
      settled = true;
      if (helloTimer != null) window.clearTimeout(helloTimer);
      window.clearTimeout(openTimer);
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      resolve(null);
    };

    const openTimer = window.setTimeout(fail, opts.openTimeoutMs);

    socket.addEventListener("open", () => {
      if (settled) return;
      window.clearTimeout(openTimer);
      helloTimer = window.setTimeout(fail, opts.helloTimeoutMs);
    });

    socket.addEventListener("error", fail);

    socket.addEventListener("message", (e: unknown) => {
      if (settled) return;
      const data = (e as { data?: unknown })?.data;
      const raw = typeof data === "string" ? data : "";
      let msg: { type?: string; protocol?: unknown; packageVersion?: unknown; version?: unknown };
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg?.type !== "SERVER_HELLO") return;
      settled = true;
      if (helloTimer != null) window.clearTimeout(helloTimer);
      window.clearTimeout(openTimer);
      resolve({ socket, hello: readHello(msg) });
    });
  });
}
