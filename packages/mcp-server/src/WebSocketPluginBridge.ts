import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import type {
  ServerToPluginMessage,
  ResultMessage,
  RunOperationMessage,
  ExecuteMessage,
  StatusMessage,
  IPluginBridge,
  BridgeStatus,
  FileInfo,
  ServerHello,
} from "@pluginos/shared";
import { parseMessage, PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { describeFiles, NO_PLUGIN_TEXT } from "./targeting.js";
import { UpgradeRouter } from "./agent/upgrade-router.js";
import { getPackageVersion } from "./version.js";

interface ConnectedFile {
  ws: WebSocket;
  fileKey: string;
  fileName: string;
  currentPage: string;
  /** When the user last acted in this file, as the plugin reports it. */
  lastUserActivityAt: number;
  /** Connection order, to break lastUserActivityAt ties. */
  seq: number;
  restConfigured: boolean;
}

interface PendingRequest {
  resolve: (value: ResultMessage) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  fileKey: string;
}

interface WebSocketServerOptions {
  portRange?: [number, number];
  httpServer?: Server;
}

export class WebSocketPluginBridge implements IPluginBridge {
  private wss: WebSocketServer | null = null;
  private httpServer: Server | null = null;
  private router: UpgradeRouter | null = null;
  private files = new Map<string, ConnectedFile>();
  private seq = 0;
  private port: number | null = null;
  private pending = new Map<string, PendingRequest>();
  private options: { portRange: [number, number] };

  constructor(options?: WebSocketServerOptions) {
    this.options = {
      portRange: options?.portRange ?? [9500, 9510],
    };
    this.httpServer = options?.httpServer ?? null;
    if (this.httpServer) {
      this.router = new UpgradeRouter(this.httpServer);
    }
  }

  getRouter(): UpgradeRouter | null {
    return this.router;
  }

  async start(): Promise<number> {
    const [min, max] = this.options.portRange;
    for (let port = min; port <= max; port++) {
      try {
        await this.tryPort(port);
        this.port = port;
        return port;
      } catch {
        continue;
      }
    }
    throw new Error(`No available port in range ${min}-${max}`);
  }

  private tryPort(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const verifyClient = (info: { origin: string }, cb: (result: boolean) => void) => {
        const origin = info.origin;
        const allowed =
          !origin ||
          origin === "null" ||
          origin.startsWith("https://www.figma.com") ||
          origin.startsWith("https://figma.com");
        cb(allowed);
      };

      if (this.httpServer) {
        // Listen first, then attach WebSocket after port is confirmed.
        // Both listeners must be removed on either outcome: listen(port, cb)
        // registers cb via once("listening"), and a callback leaked by a
        // failed EADDRINUSE attempt would fire again on the eventually
        // successful bind — constructing one WebSocketServer per failed
        // attempt and crashing ws with "handleUpgrade() was called more
        // than once" on the first client connection.
        const cleanup = () => {
          this.httpServer!.removeListener("error", onError);
          this.httpServer!.removeListener("listening", onListening);
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const onListening = () => {
          cleanup();
          const wss = new WebSocketServer({ noServer: true });
          this.router!.register("/", wss);
          this.wss = wss;
          this.setupServer();
          resolve();
        };
        this.httpServer.once("error", onError);
        this.httpServer.once("listening", onListening);
        this.httpServer.listen(port, process.env.PLUGINOS_HOST || "127.0.0.1");
      } else {
        // Standalone WebSocket server (tests)
        const wss = new WebSocketServer({
          port,
          host: process.env.PLUGINOS_HOST || "127.0.0.1",
          verifyClient,
        });
        wss.on("listening", () => {
          this.wss = wss;
          this.setupServer();
          resolve();
        });
        wss.on("error", reject);
      }
    });
  }

  private setupServer(): void {
    this.wss!.on("connection", (ws) => {
      let fileKey: string | null = null;

      // Emit a hello message so the plugin UI can check version compatibility
      // before treating this connection as usable.
      try {
        const packageVersion = getPackageVersion();
        // TEMPORARY: `version` duplicates packageVersion for the 0.8 plugin
        // UI, which reads it from SERVER_HELLO. Removed in Task 7 (plugin update).
        const hello: ServerHello & { version: string } = {
          type: "SERVER_HELLO",
          protocol: PLUGINOS_PROTOCOL,
          packageVersion,
          version: packageVersion,
        };
        ws.send(JSON.stringify(hello));
      } catch {
        // ignore — socket may already be closing
      }

      ws.on("message", (data) => {
        const msg = parseMessage(data.toString());
        if (!msg) return;

        if (msg.type === "result") {
          const pending = this.pending.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(msg.id);
            pending.resolve(msg as ResultMessage);
          }
        } else if (msg.type === "status") {
          const status = msg as StatusMessage;
          // An empty id is a protocol error (spec 6.3): never file it under a placeholder.
          if (!status.fileId) return;
          const key = status.fileId;
          const previousKey = fileKey;
          // Identity upgrade: the plugin can legitimately change its reported
          // fileKey mid-connection (e.g. synthetic id -> verified real key
          // once list_comments validates one). If it does, drop the stale
          // entry for the old key on this same socket so we don't end up
          // double-counting one connection as two files, and re-key any
          // in-flight pending requests so their close-cleanup still matches.
          if (previousKey && previousKey !== key) {
            this.files.delete(previousKey);
            for (const p of this.pending.values()) {
              if (p.fileKey === previousKey) {
                p.fileKey = key;
              }
            }
          }
          fileKey = key;
          this.files.set(key, {
            ws,
            fileKey: key,
            fileName: status.fileName,
            currentPage: status.currentPage,
            lastUserActivityAt:
              typeof status.lastUserActivityAt === "number"
                ? status.lastUserActivityAt
                : Date.now(),
            seq: ++this.seq,
            restConfigured: status.rest_configured === true,
          });
        }
      });

      ws.on("close", () => {
        if (fileKey && this.files.get(fileKey)?.ws === ws) {
          this.files.delete(fileKey);
        }
        // Only reject pending requests for THIS file
        for (const [id, p] of this.pending) {
          if (p.fileKey === fileKey) {
            clearTimeout(p.timer);
            this.pending.delete(id);
            p.reject(new Error("Plugin disconnected"));
          }
        }
      });
    });
  }

  isConnected(fileId?: string): boolean {
    if (fileId) return this.files.has(fileId);
    return this.files.size > 0;
  }

  /** The file the user acted in most recently (latest connection on a tie). */
  private mostRecent(): ConnectedFile | null {
    let best: ConnectedFile | null = null;
    for (const f of this.files.values()) {
      if (
        !best ||
        f.lastUserActivityAt > best.lastUserActivityAt ||
        (f.lastUserActivityAt === best.lastUserActivityAt && f.seq > best.seq)
      ) {
        best = f;
      }
    }
    return best;
  }

  listFiles(): FileInfo[] {
    return Array.from(this.files.values()).map((f) => ({
      fileId: f.fileKey,
      fileName: f.fileName,
      currentPage: f.currentPage,
      editorType: "figma" as const,
      background: false,
      stale: false,
      lastUserActivityAt: f.lastUserActivityAt,
      targetedBy: [],
    }));
  }

  getStatus(): BridgeStatus {
    // Informational only: targeting is per session (see targeting.ts).
    const active = this.mostRecent();
    return {
      connected: this.files.size > 0,
      fileKey: active?.fileKey ?? null,
      fileName: active?.fileName ?? null,
      currentPage: active?.currentPage ?? null,
      port: this.port,
      connectedFiles: this.files.size,
      rest: active ? (active.restConfigured ? "configured" : "not_configured") : null,
    };
  }

  sendAndWait(
    message: ServerToPluginMessage,
    timeout: number = 30000,
    fileId?: string
  ): Promise<ResultMessage> {
    return new Promise((resolve, reject) => {
      // Sessions resolve their target before calling; the bridge never
      // guesses between files. Without an id only a lone file qualifies.
      let file: ConnectedFile | undefined;
      if (fileId) {
        file = this.files.get(fileId);
        if (!file) {
          const listing = describeFiles(this.listFiles());
          reject(
            new Error(
              this.files.size === 0
                ? `File "${fileId}" is not connected. ${NO_PLUGIN_TEXT}`
                : `File "${fileId}" is not connected. Connected files: ${listing}.`
            )
          );
          return;
        }
      } else if (this.files.size === 1) {
        file = this.files.values().next().value;
      } else {
        reject(
          new Error(
            this.files.size === 0
              ? NO_PLUGIN_TEXT
              : `Several files are connected; name one. Connected files: ${describeFiles(this.listFiles())}.`
          )
        );
        return;
      }
      if (!file) {
        reject(new Error(NO_PLUGIN_TEXT));
        return;
      }
      const targetKey = file.fileKey;
      if (file.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`Connection to "${file.fileName}" is not open.`));
        return;
      }

      const requestId = (message as RunOperationMessage | ExecuteMessage).id;
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Operation timed out after ${timeout}ms`));
      }, timeout);

      this.pending.set(requestId, { resolve, reject, timer, fileKey: targetKey });
      file.ws.send(JSON.stringify(message));
    });
  }

  async close(): Promise<void> {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Server closing"));
    }
    this.pending.clear();

    for (const f of this.files.values()) {
      f.ws.close();
    }
    this.files.clear();

    return new Promise((resolve) => {
      if (this.wss) {
        this.wss.close(() => resolve());
      } else {
        resolve();
      }
    });
  }
}
