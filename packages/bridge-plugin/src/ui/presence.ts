/**
 * Presence for the shared daemon: heartbeat replies and tab visibility.
 *
 * In a background Figma tab, plugin timers are clamped to about 1 s but
 * messages arrive at once, so a ping is answered right here in the UI layer
 * on receipt, never via a code.ts round-trip or a timer.
 */

export interface SendLike {
  send(data: string): void;
}

export interface PostTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** Answers `{type:"ping", t}` with `{type:"pong", t}`. Returns true if handled. */
export function answerPing(msg: unknown, socket: SendLike): boolean {
  const m = msg as { type?: unknown; t?: unknown } | null;
  if (!m || m.type !== "ping") return false;
  try {
    socket.send(JSON.stringify({ type: "pong", t: m.t }));
  } catch {
    // socket closed mid-send; the reconnect loop takes over
  }
  return true;
}

export type Visibility = "visible" | "hidden";

function readVisibility(doc: Document): Visibility {
  return doc.visibilityState === "hidden" ? "hidden" : "visible";
}

/**
 * Posts `{type:"visibility", visibility}` to code.ts now and on every change,
 * so code.ts can re-send status. Returns a cleanup function.
 */
export function startVisibilityReporting(target: PostTarget, doc: Document): () => void {
  const post = (): void => {
    target.postMessage(
      { pluginMessage: { type: "visibility", visibility: readVisibility(doc) } },
      "*"
    );
  };
  doc.addEventListener("visibilitychange", post);
  post();
  return () => doc.removeEventListener("visibilitychange", post);
}

/**
 * Text of a server `{type:"error", message}` frame (e.g. "the same file is
 * open twice"), for the activity log. Returns null for any other frame.
 */
export function serverErrorText(msg: unknown): string | null {
  const m = msg as { type?: unknown; message?: unknown } | null;
  if (!m || m.type !== "error") return null;
  return typeof m.message === "string" && m.message ? m.message : "Unknown server error";
}
