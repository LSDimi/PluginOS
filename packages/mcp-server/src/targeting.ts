import type { FileInfo } from "@pluginos/shared";
import type { Session } from "./sessions/session-registry.js";

export type TargetResult =
  | { fileId: string; note?: string }
  | { needsChoice: FileInfo[] }
  | { error: string };

export const NO_PLUGIN_TEXT =
  "No plugin connected. Open PluginOS Bridge in Figma (Plugins > PluginOS Bridge > Run). Not installed? Install it from Figma Community or run npx pluginos install.";

/** A known file that is not connected: most likely its plugin is reconnecting. */
export function notConnectedText(what: string): string {
  return (
    `${what} is not connected right now (it may be reconnecting). ` +
    "Call wait_for_reconnect. Don't switch files unless the user asks."
  );
}

/** How the session's own target is named in messages. */
export function describeTarget(session: Session): string {
  const id = session.targetFileId ?? "";
  return session.targetFileName ? `"${session.targetFileName}" (${id})` : `File ${id}`;
}

export function describeFiles(files: FileInfo[]): string {
  return files.map((f) => `"${f.fileName}" (${f.fileId})`).join(", ") || "none";
}

/** Does `requested` name this session's own target (its id, or its recorded name)? */
export function namesOwnTarget(session: Session, requested: string): boolean {
  if (!session.targetFileId) return false;
  if (requested === session.targetFileId) return true;
  const name = session.targetFileName;
  return !!name && name.toLowerCase() === requested.toLowerCase();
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
 *     is not connected this is an error — never another file);
 *  3. exactly one file connected — becomes sticky, unless another session
 *     targets it: then a write must name it (or the user picks it), and a
 *     read goes there with a note but does not stick;
 *  4. ask (client supports elicitation), else reads go to the file the user
 *     was most recently active in with a note, writes are refused.
 * `targetedByOthers` names the other sessions whose target is a file.
 */
export function resolveTarget(
  files: FileInfo[],
  requested: string | undefined,
  session: Session,
  kind: "read" | "write",
  targetedByOthers: (fileId: string) => string[] = () => []
): TargetResult {
  if (requested) {
    // A name (or id) that is the session's own target means that file, by id:
    // never another file that happens to share its name.
    if (namesOwnTarget(session, requested)) {
      const own = files.find((f) => f.fileId === session.targetFileId);
      return own ? { fileId: own.fileId } : { error: notConnectedText(describeTarget(session)) };
    }
    const hit = matchFile(files, requested);
    if (!hit) {
      // Offer only files no other session works in (another session's
      // target is never suggested).
      const free = files.filter((f) => targetedByOthers(f.fileId).length === 0);
      return {
        error: `File "${requested}" is not connected (or its name is ambiguous). Open files no other session uses: ${describeFiles(free)}.`,
      };
    }
    session.targetFileId = hit.fileId;
    return { fileId: hit.fileId };
  }

  if (session.targetFileId) {
    const sticky = files.find((f) => f.fileId === session.targetFileId);
    if (sticky) return { fileId: sticky.fileId };
    // Never list other files here: they may be other sessions' targets.
    return { error: notConnectedText(describeTarget(session)) };
  }

  if (files.length === 0) return { error: NO_PLUGIN_TEXT };
  if (files.length === 1) {
    const only = files[0];
    const others = targetedByOthers(only.fileId);
    if (others.length === 0) {
      session.targetFileId = only.fileId;
      return { fileId: only.fileId };
    }
    const users = others.join(", ");
    if (kind === "read") {
      return {
        fileId: only.fileId,
        note:
          `Read from "${only.fileName}", the only open file; ${users} works in it, so it was ` +
          "not made this session's target. Pass `file` or call list_files { use } to choose.",
      };
    }
    if (session.clientSupportsElicitation) return { needsChoice: files };
    return {
      error:
        `The only open file, "${only.fileName}" (${only.fileId}), is ${users}'s target, so the ` +
        "write was not sent. Ask the user which file to work in, then pass `file` or call " +
        "list_files { use }.",
    };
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
