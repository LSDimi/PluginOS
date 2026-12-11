import type { ServerToPluginMessage, ResultMessage } from "./protocol.js";

export interface FileInfo {
  fileId: string;
  fileName: string;
  currentPage: string;
  editorType: "figma" | "figjam" | "slides" | "buzz" | "dev";
  background: boolean;
  stale: boolean;
  lastUserActivityAt: number;
  targetedBy: string[];
  /** Capabilities the file's plugin advertised ([] for an old plugin). */
  features?: string[];
}

export interface BridgeStatus {
  connected: boolean;
  fileId: string | null;
  fileName: string | null;
  currentPage: string | null;
  port: number | null;
  connectedFiles: number;
  rest: "configured" | "not_configured" | null;
}

/** The part of AbortSignal the bridge uses (shared has no DOM/Node typings). */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface IPluginBridge {
  sendAndWait(
    message: ServerToPluginMessage,
    /** Idle window (ms): the call fails after this long with neither a result nor a PROGRESS. */
    timeout?: number,
    fileId?: string,
    /** "write" calls queue per file (one at a time, in order); "read" (default) bypasses the queue. */
    kind?: "read" | "write",
    /**
     * Aborting drops a call still waiting in the queue (it never runs); once
     * sent, it sends CANCEL and waits up to 5 s for the plugin's result.
     */
    signal?: AbortSignalLike,
    /** Called on each PROGRESS; when given, the request carries `progress: true`. */
    onProgress?: (p: { done: number; total?: number; message?: string }) => void
  ): Promise<ResultMessage>;

  /** True while any queued write is waiting or running (a daemon in that state is busy). */
  writesBusy?(): boolean;

  /**
   * Bridge-wide status. The file fields describe `fileId` when given (null
   * when it is not connected), no file when `null`, and the file the user was
   * most recently active in when omitted.
   */
  getStatus(fileId?: string | null): BridgeStatus;

  listFiles(): FileInfo[];

  isConnected(fileId?: string): boolean;

  /**
   * Identity of the plugin socket currently serving `fileId` (changes when
   * the plugin reconnects), or null when the file is not connected.
   */
  connectionId?(fileId: string): number | null;
}
