import type { FileInfo } from "@pluginos/shared";
import type { Session } from "./sessions/session-registry.js";

export type TargetResult =
  | { fileId: string; note?: string }
  | { needsChoice: FileInfo[] }
  | { error: string };

export const NO_PLUGIN_TEXT = "No plugin connected. Open PluginOS Bridge in Figma.";

export function describeFiles(files: FileInfo[]): string {
  return files.map((f) => `"${f.fileName}" (${f.fileId})`).join(", ") || "none";
}

/** Exact id, else a unique case-insensitive name match. */
export function matchFile(files: FileInfo[], requested: string): FileInfo | null {
  const byId = files.find((f) => f.fileId === requested);
  if (byId) return byId;
  const lower = requested.toLowerCase();
  const byName = files.filter((f) => (f.fileName || "").toLowerCase() === lower);
  return byName.length === 1 ? byName[0] : null;
}

/**
 * Spec 6.3: which file a session's call goes to.
 *  1. explicit `file` (id or unique case-insensitive name) — becomes sticky;
 *  2. the session's sticky target (by id, so a rename keeps it; if that file
 *     is gone this is an error — never another file);
 *  3. exactly one file connected — becomes sticky;
 *  4. ask (client supports elicitation), else reads go to the file the user
 *     was most recently active in with a note, writes are refused.
 */
export function resolveTarget(
  files: FileInfo[],
  requested: string | undefined,
  session: Session,
  kind: "read" | "write"
): TargetResult {
  if (requested) {
    const hit = matchFile(files, requested);
    if (!hit) {
      return {
        error: `File "${requested}" is not connected (or its name is ambiguous). Connected files: ${describeFiles(files)}.`,
      };
    }
    session.targetFileId = hit.fileId;
    return { fileId: hit.fileId };
  }

  if (session.targetFileId) {
    const sticky = files.find((f) => f.fileId === session.targetFileId);
    if (sticky) return { fileId: sticky.fileId };
    return {
      error:
        `This session's target file (${session.targetFileId}) is no longer open in Figma. ` +
        `Reopen it, or pick one with list_files { use }. Connected files: ${describeFiles(files)}.`,
    };
  }

  if (files.length === 0) return { error: NO_PLUGIN_TEXT };
  if (files.length === 1) {
    session.targetFileId = files[0].fileId;
    return { fileId: files[0].fileId };
  }

  if (session.clientSupportsElicitation) return { needsChoice: files };

  if (kind === "read") {
    const recent = files.reduce((a, b) => (b.lastUserActivityAt > a.lastUserActivityAt ? b : a));
    return {
      fileId: recent.fileId,
      note:
        `Several files are open and none is targeted; read from "${recent.fileName}", ` +
        "the one the user was most recently active in. Pass `file` or call list_files { use } to choose.",
    };
  }
  return {
    error:
      `Several files are open and this session has not picked one, so the write was not sent. ` +
      `Pass \`file\` or call list_files { use } with one of: ${describeFiles(files)}.`,
  };
}
