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
}

export interface BridgeStatus {
  connected: boolean;
  fileKey: string | null;
  fileName: string | null;
  currentPage: string | null;
  port: number | null;
  connectedFiles: number;
  rest: "configured" | "not_configured" | null;
}

export interface IPluginBridge {
  sendAndWait(
    message: ServerToPluginMessage,
    timeout?: number,
    fileId?: string
  ): Promise<ResultMessage>;

  getStatus(): BridgeStatus;

  listFiles(): FileInfo[];

  isConnected(fileId?: string): boolean;
}
