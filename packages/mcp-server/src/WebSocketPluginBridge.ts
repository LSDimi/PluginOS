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
  ErrorMessage,
  SessionsMessage,
  OpStartMessage,
  OpEndMessage,
  ProgressMessage,
} from "@pluginos/shared";
import { createCancelMessage, parseMessage, PLUGINOS_PROTOCOL } from "@pluginos/shared";
import { describeFiles, notConnectedText } from "./targeting.js";
import { noPluginText, notePluginConnected } from "./first-run.js";
import { UpgradeRouter } from "./agent/upgrade-router.js";
import type { SessionRegistry } from "./sessions/session-registry.js";
import { getPackageVersion } from "./version.js";
import { displayManifestPath } from "./bridge-paths.js";
import { WriteNotStartedError, WriteQueue } from "./write-queue.js";

/** After CANCEL, how long the bridge waits for the plugin's (cancelled) result. */
export const CANCEL_CONFIRM_MS = 5000;
export const UNCONFIRMED_CANCEL_TEXT =
  "Cancelled; the plugin did not confirm in 5 s, so the op may still finish.";

/** A request's progress, as the plugin reports it. */
export interface BridgeProgress {
  done: number;
  total?: number;
  message?: string;
}

interface ConnectedFile {
  ws: WebSocket;
  /** Per-socket identity: a reconnect (new socket) gets a new one. */
  connId: number;
  fileId: string;
  fileName: string;
  currentPage: string;
  /** When the user last acted in this file, as the plugin reports it. */
  lastUserActivityAt: number;
  /** Connection order, to break lastUserActivityAt ties. */
  seq: number;
  restConfigured: boolean;
  editorType: FileInfo["editorType"];
  /** The Figma tab is hidden: its timers are throttled but it still answers. */
  background: boolean;
  /** Capabilities the plugin advertised in its status ([] for an old plugin). */
  features: string[];
}

interface PendingRequest {
  resolve: (value: ResultMessage) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** The socket the request went out on: only its close rejects it. */
  ws: WebSocket;
  /** A PROGRESS frame for this request arrived (resets the idle timer). */
  onProgress: (p: BridgeProgress) => void;
}

interface WebSocketServerOptions {
  portRange?: [number, number];
  httpServer?: Server;
  /** Server-driven ping cadence. Default 30_000. */
  heartbeatMs?: number;
  /** A file silent this long is marked stale (still listed and routable). Default 120_000. */
  staleAfterMs?: number;
  /** Source of `targetedBy` labels. */
  registry?: SessionRegistry;
}

export class WebSocketPluginBridge implements IPluginBridge {
  /** One per daemon: every session's server shares this bridge. */
  private writeQueue = new WriteQueue();
  private wss: WebSocketServer | null = null;
  private httpServer: Server | null = null;
  private router: UpgradeRouter | null = null;
  private files = new Map<string, ConnectedFile>();
  private seq = 0;
  private connCounter = 0;
  private port: number | null = null;
  private pending = new Map<string, PendingRequest>();
  private options: { portRange: [number, number] };
  private heartbeatMs: number;
  private staleAfterMs: number;
  private registry: SessionRegistry | null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  /** Last time each socket said anything (any message counts as alive). */
  private lastSeen = new Map<WebSocket, number>();
  /** Running op names per session id, oldest first (the panel shows the newest). */
  private running = new Map<string, string[]>();
  /** Last committed journal entry per file, for the panel footer. */
  private lastEdits = new Map<
    string,
    { edit: NonNullable<SessionsMessage["lastEdit"]>; entryId: string }
  >();
  /** Last SESSIONS frame sent per socket: identical frames are skipped. */
  private lastSessionsFrame = new WeakMap<WebSocket, string>();
  private broadcastScheduled = false;

  constructor(options?: WebSocketServerOptions) {
    this.options = {
      portRange: options?.portRange ?? [9500, 9510],
    };
    this.heartbeatMs = options?.heartbeatMs ?? 30_000;
    this.staleAfterMs = options?.staleAfterMs ?? 120_000;
    this.registry = options?.registry ?? null;
    this.registry?.onChange(() => this.scheduleSessionsBroadcast());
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

  private startHeartbeat(): void {
    if (this.heartbeatTimer || this.heartbeatMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      const ping = JSON.stringify({ type: "ping", t: Date.now() });
      for (const ws of this.wss?.clients ?? []) {
        if (ws.readyState === WebSocket.OPEN) ws.send(ping);
      }
    }, this.heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private setupServer(): void {
    this.startHeartbeat();
    this.wss!.on("connection", (ws) => {
      let fileKey: string | null = null;
      // Set after we ask this socket to restamp; its duplicate statuses are
      // ignored until it answers `restamped`.
      let restamping = false;
      // Set once we have explained that this file's id cannot change.
      let sameFileErrorSent = false;
      const connId = ++this.connCounter;
      this.lastSeen.set(ws, Date.now());

      // Emit a hello message so the plugin UI can check version compatibility
      // before treating this connection as usable.
      try {
        const hello: ServerHello = {
          type: "SERVER_HELLO",
          protocol: PLUGINOS_PROTOCOL,
          packageVersion: getPackageVersion(),
          manifestPath: displayManifestPath(),
          platform: process.platform,
        };
        ws.send(JSON.stringify(hello));
      } catch {
        // ignore — socket may already be closing
      }

      ws.on("message", (data) => {
        this.lastSeen.set(ws, Date.now());
        const raw = data.toString();
        const msg = parseMessage(raw);
        if (!msg) {
          // parseMessage drops a status without an id; tell the plugin why.
          try {
            const o = JSON.parse(raw) as { type?: unknown };
            if (o && o.type === "status") {
              const error: ErrorMessage = {
                type: "error",
                message: "status needs a non-empty fileId; the file was not registered.",
              };
              ws.send(JSON.stringify(error));
            }
          } catch {
            // not JSON: ignore
          }
          return;
        }

        if (msg.type === "pong") return;

        if (msg.type === "restamped") {
          const { oldId, newId } = msg;
          if (newId === oldId) {
            // The id cannot change (a real file key: the same file is open
            // twice). Terminal: keep the latch so later statuses do not
            // re-trigger restamp, and say why once.
            if (!sameFileErrorSent) {
              sameFileErrorSent = true;
              const error: ErrorMessage = {
                type: "error",
                message: `This file (${oldId}) is already connected from another tab or app; the same file is open twice, so this copy was not registered. Close the duplicate Figma tab to use this one.`,
              };
              ws.send(JSON.stringify(error));
            }
            return;
          }
          restamping = false;
          const entry = this.files.get(oldId);
          if (entry && entry.ws === ws && newId && !this.files.has(newId)) {
            this.files.delete(oldId);
            entry.fileId = newId;
            this.files.set(newId, entry);
            fileKey = newId;
          }
          return;
        }

        if (msg.type === "PROGRESS") {
          const p = msg as ProgressMessage;
          const pending = this.pending.get(p.id);
          if (pending && pending.ws === ws && typeof p.done === "number") {
            const out: BridgeProgress = { done: p.done };
            if (typeof p.total === "number") out.total = p.total;
            if (typeof p.message === "string") out.message = p.message;
            pending.onProgress(out);
          }
          return;
        }

        if (msg.type === "result") {
          const pending = this.pending.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(msg.id);
            pending.resolve(msg as ResultMessage);
          }
        } else if (msg.type === "status") {
          const status = msg as StatusMessage;
          const key = status.fileId;
          // Two tabs claiming one id (a duplicated Figma file): the file that
          // was here first keeps it; the newcomer is told to take a new one.
          const holder = this.files.get(key);
          if (holder && holder.ws !== ws && holder.ws.readyState === WebSocket.OPEN) {
            if (!restamping) {
              restamping = true;
              ws.send(JSON.stringify({ type: "restamp", reason: "duplicate_id" }));
            }
            return;
          }
          const previousKey = fileKey;
          // Identity upgrade: the plugin can legitimately change its reported
          // fileKey mid-connection (e.g. synthetic id -> verified real key
          // once list_comments validates one). If it does, drop the stale
          // entry for the old key on this same socket so we don't end up
          // double-counting one connection as two files. In-flight requests
          // are tied to the socket, so they need no re-keying.
          if (previousKey && previousKey !== key) {
            this.files.delete(previousKey);
          }
          fileKey = key;
          notePluginConnected();
          this.files.set(key, {
            ws,
            connId,
            fileId: key,
            fileName: status.fileName,
            currentPage: status.currentPage,
            lastUserActivityAt:
              typeof status.lastUserActivityAt === "number"
                ? status.lastUserActivityAt
                : Date.now(),
            seq: ++this.seq,
            restConfigured: status.rest_configured === true,
            editorType: status.editorType ?? "figma",
            background: status.visibility === "hidden",
            features: Array.isArray(status.features)
              ? status.features.filter((x): x is string => typeof x === "string")
              : [],
          });
          this.scheduleSessionsBroadcast();
        }
      });

      ws.on("close", () => {
        this.lastSeen.delete(ws);
        if (fileKey && this.files.get(fileKey)?.ws === ws) {
          this.files.delete(fileKey);
          this.lastEdits.delete(fileKey);
        }
        // Only reject requests sent on THIS socket: a reloaded plugin may
        // already hold the same file id on a new socket.
        for (const [id, p] of this.pending) {
          if (p.ws === ws) {
            clearTimeout(p.timer);
            this.pending.delete(id);
            p.reject(new Error("Plugin disconnected"));
          }
        }
      });
    });
  }

  /** One frame per burst: changes in the same tick share a broadcast. */
  private scheduleSessionsBroadcast(): void {
    if (this.broadcastScheduled) return;
    this.broadcastScheduled = true;
    queueMicrotask(() => {
      this.broadcastScheduled = false;
      this.broadcastSessions();
    });
  }

  private broadcastSessions(): void {
    const sessions = this.registry?.list() ?? [];
    for (const f of this.files.values()) {
      if (f.ws.readyState !== WebSocket.OPEN) continue;
      const msg: SessionsMessage = {
        type: "SESSIONS",
        sessions: sessions.map((s) => ({
          label: s.label,
          targetsThisFile: s.targetFileId === f.fileId,
          activity: this.running.get(s.id)?.at(-1) ?? "idle",
        })),
        lastEdit: this.lastEdits.get(f.fileId)?.edit ?? null,
      };
      const frame = JSON.stringify(msg);
      if (this.lastSessionsFrame.get(f.ws) === frame) continue;
      this.lastSessionsFrame.set(f.ws, frame);
      try {
        f.ws.send(frame);
      } catch {
        // socket closing: the next status or reconnect resends
      }
    }
  }

  /** Mark `name` as running for the session until `fn` settles (reads and writes both count). */
  private async tracked<T>(sessionId: string, name: string, fn: () => Promise<T>): Promise<T> {
    if (!sessionId) return fn();
    const list = this.running.get(sessionId) ?? [];
    list.push(name);
    this.running.set(sessionId, list);
    this.scheduleSessionsBroadcast();
    try {
      return await fn();
    } finally {
      const i = list.indexOf(name);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) this.running.delete(sessionId);
      this.scheduleSessionsBroadcast();
    }
  }

  /**
   * A journal commit shows in the result (`journal_entry`, beside `result` for
   * execute_figma, or in a failed run's partial note). The result does not
   * say whether the entry was truncated, so it counts as revertable.
   */
  private noteJournalCommit(fileKey: string, label: string, r: ResultMessage): void {
    const inResult = (r.result as { journal_entry?: unknown } | null | undefined)?.journal_entry;
    const inMeta = r.meta?.journal_entry;
    const inError = r.error ? /journal_entry (\S+?)[,)]/.exec(r.error)?.[1] : undefined;
    const id = [inResult, inMeta, inError].find((v) => typeof v === "string" && v !== "");
    if (!id) return;
    this.lastEdits.set(fileKey, {
      edit: { label, at: new Date().toISOString(), revertable: true },
      entryId: id as string,
    });
    this.scheduleSessionsBroadcast();
  }

  /** A revert result lists the entry ids it reverted; the matching last edit stops being revertable. */
  private noteReverts(r: ResultMessage): void {
    const list = (r.result as { reverted?: unknown } | null | undefined)?.reverted;
    const ids = new Set<string>();
    if (Array.isArray(list)) for (const x of list) if (typeof x === "string") ids.add(x);
    if (ids.size === 0) return;
    for (const e of this.lastEdits.values()) {
      if (e.edit.revertable && ids.has(e.entryId)) {
        e.edit = { ...e.edit, revertable: false };
        this.scheduleSessionsBroadcast();
      }
    }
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

  private isStale(f: ConnectedFile): boolean {
    const seen = this.lastSeen.get(f.ws) ?? 0;
    return Date.now() - seen > this.staleAfterMs;
  }

  listFiles(): FileInfo[] {
    return Array.from(this.files.values()).map((f) => ({
      fileId: f.fileId,
      fileName: f.fileName,
      currentPage: f.currentPage,
      editorType: f.editorType,
      background: f.background,
      stale: this.isStale(f),
      lastUserActivityAt: f.lastUserActivityAt,
      targetedBy: this.registry?.targetsOf(f.fileId) ?? [],
      features: f.features,
    }));
  }

  connectionId(fileId: string): number | null {
    return this.files.get(fileId)?.connId ?? null;
  }

  getStatus(fileId?: string | null): BridgeStatus {
    // Informational only: targeting is per session (see targeting.ts).
    const active =
      fileId === undefined ? this.mostRecent() : fileId ? (this.files.get(fileId) ?? null) : null;
    return {
      connected: this.files.size > 0,
      fileId: active?.fileId ?? null,
      fileName: active?.fileName ?? null,
      currentPage: active?.currentPage ?? null,
      port: this.port,
      connectedFiles: this.files.size,
      rest: active ? (active.restConfigured ? "configured" : "not_configured") : null,
    };
  }

  writesBusy(): boolean {
    return this.writeQueue.busy();
  }

  async sendAndWait(
    message: ServerToPluginMessage,
    timeout: number = 30000,
    fileId?: string,
    kind: "read" | "write" = "read",
    signal?: AbortSignal,
    onProgress?: (p: BridgeProgress) => void
  ): Promise<ResultMessage> {
    // `timeout` is an idle window: each PROGRESS for this request restarts it.
    if (onProgress) (message as RunOperationMessage | ExecuteMessage).progress = true;
    const s = (message as RunOperationMessage | ExecuteMessage).session;
    const name =
      message.type === "execute"
        ? "execute_figma"
        : ((message as RunOperationMessage).operation ?? message.type);
    const sessionId = s?.id ?? "";
    if (kind === "read")
      return this.tracked(sessionId, name, () =>
        this.dispatch(message, timeout, fileId, undefined, signal, onProgress)
      );
    // Queue key: the named file, else the lone connected one (dispatch rejects otherwise).
    const key = fileId ?? (this.files.size === 1 ? [...this.files.keys()][0]! : "");
    const { value, note } = await this.writeQueue.run(
      key,
      { id: sessionId, label: s?.label ?? "" },
      (hold) =>
        this.tracked(sessionId, name, async () => {
          // Credit the file the write actually went to (with no id, the lone
          // file at dispatch), even if files connect while it runs.
          let sentTo = "";
          const r = await this.dispatch(
            message,
            timeout,
            fileId,
            (k) => (sentTo = k),
            signal,
            onProgress,
            hold
          );
          if (sentTo) this.noteJournalCommit(sentTo, s?.label ?? "", r);
          this.noteReverts(r);
          return r;
        }),
      { signal, waitMs: timeout, succeeded: (r) => r.success }
    );
    return note ? { ...value, queueNote: note } : value;
  }

  private dispatch(
    message: ServerToPluginMessage,
    timeout: number,
    fileId?: string,
    onSent?: (fileKey: string) => void,
    signal?: AbortSignal,
    onProgress?: (p: BridgeProgress) => void,
    onLinger?: (settled: Promise<void>) => void
  ): Promise<ResultMessage> {
    return new Promise((resolve, reject) => {
      // Sessions resolve their target before calling; the bridge never
      // guesses between files. Without an id only a lone file qualifies.
      let file: ConnectedFile | undefined;
      if (fileId) {
        file = this.files.get(fileId);
        if (!file) {
          // Never list the other files here: they may be other sessions'
          // targets, and this one is most likely reconnecting.
          reject(new Error(notConnectedText(`File "${fileId}"`)));
          return;
        }
      } else if (this.files.size === 1) {
        file = this.files.values().next().value as ConnectedFile;
      } else {
        reject(
          new Error(
            this.files.size === 0
              ? noPluginText()
              : `Several files are connected; name one. Connected files: ${describeFiles(this.listFiles())}.`
          )
        );
        return;
      }
      if (file.ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`Connection to "${file.fileName}" is not open.`));
        return;
      }

      if (signal?.aborted) {
        reject(new WriteNotStartedError("Cancelled before it was sent; nothing ran.", "aborted"));
        return;
      }

      const ws = file.ws;
      const requestId = (message as RunOperationMessage | ExecuteMessage).id;
      const telemetry = this.opTelemetry(message, ws);
      let cancelling = false;
      // Set once the caller was answered without the plugin's result.
      let endLinger: (() => void) | null = null;
      const fail = (err: Error): void => {
        if (endLinger || this.pending.get(requestId) !== entry) return;
        signal?.removeEventListener("abort", onAbort);
        telemetry.end("error", err.message);
        // The plugin may still be running it (user code cannot be stopped):
        // keep the entry until its late result, the socket closing, or a hard
        // cap of one more idle window, so a write's slot is not freed early.
        cancelling = true;
        clearTimeout(entry.timer);
        let done: () => void = () => {};
        const settled = new Promise<void>((r) => (done = r));
        endLinger = () => {
          clearTimeout(entry.timer);
          if (this.pending.get(requestId) === entry) this.pending.delete(requestId);
          done();
        };
        entry.timer = setTimeout(endLinger, timeout);
        onLinger?.(settled);
        reject(err);
      };
      // Idle window: restarted by every PROGRESS until a CANCEL went out.
      const idle = () =>
        setTimeout(() => fail(new Error(`No response or progress for ${timeout} ms`)), timeout);
      const onAbort = (): void => {
        if (cancelling || this.pending.get(requestId) !== entry) return;
        cancelling = true;
        clearTimeout(entry.timer);
        try {
          ws.send(JSON.stringify(createCancelMessage(requestId)));
        } catch {
          // socket closing: its close rejects the request
        }
        entry.timer = setTimeout(() => fail(new Error(UNCONFIRMED_CANCEL_TEXT)), CANCEL_CONFIRM_MS);
      };
      const entry: PendingRequest = {
        resolve: (r) => {
          if (endLinger) return endLinger();
          signal?.removeEventListener("abort", onAbort);
          telemetry.end(r.success ? "ok" : "error", r.success ? undefined : r.error);
          resolve(r);
        },
        reject: (e) => {
          if (endLinger) return endLinger();
          signal?.removeEventListener("abort", onAbort);
          telemetry.end("error", e.message);
          reject(e);
        },
        timer: idle(),
        ws,
        onProgress: (p) => {
          if (cancelling) return;
          clearTimeout(entry.timer);
          entry.timer = idle();
          try {
            onProgress?.(p);
          } catch {
            // a caller's progress hook never breaks the request
          }
        },
      };

      this.pending.set(requestId, entry);
      signal?.addEventListener("abort", onAbort, { once: true });
      ws.send(JSON.stringify(message));
      telemetry.start();
      onSent?.(file.fileId);
    });
  }

  /**
   * OP_START / OP_END for the panel's activity log, sent only to the socket
   * the request went to. Never carries params or code (the panel may be
   * screen-shared). Internal requests (`__*` operations, anything but
   * run_operation / execute) send nothing.
   */
  private opTelemetry(
    message: ServerToPluginMessage,
    ws: WebSocket
  ): { start: () => void; end: (status: "ok" | "error", error?: string) => void } {
    const noop = { start: () => {}, end: () => {} };
    let op: string;
    if (message.type === "execute") op = "execute_figma";
    else if (message.type === "run_operation" && !message.operation.startsWith("__"))
      op = message.operation;
    else return noop;
    const label = (message as RunOperationMessage | ExecuteMessage).session?.label ?? "";
    const send = (m: OpStartMessage | OpEndMessage) => {
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
      } catch {
        // socket closing: the log just misses a row
      }
    };
    const t0 = Date.now();
    let ended = false;
    return {
      start: () => send({ type: "OP_START", op, label, params: {} }),
      end: (status, error) => {
        if (ended) return;
        ended = true;
        const m: OpEndMessage = { type: "OP_END", op, status, durationMs: Date.now() - t0 };
        if (error) {
          // User code can appear after the first line of an execute error.
          m.error =
            op === "execute_figma" ? error.split(/\r?\n/)[0]!.slice(0, 120) : error.slice(0, 200);
        }
        send(m);
      },
    };
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Server closing"));
    }
    this.pending.clear();

    this.files.clear();

    return new Promise((resolve) => {
      if (this.wss) {
        // Every socket, registered as a file or not (pre-status, mid-restamp,
        // "open twice"): wss.close() waits for all clients in noServer mode.
        for (const ws of this.wss.clients) ws.terminate();
        this.wss.close(() => resolve());
      } else {
        resolve();
      }
    });
  }
}
