import { randomUUID } from "node:crypto";
import type { HandoverState } from "../agent/protocol.js";

/** One attached agent: its label (shown to people) and its own target file. */
export interface Session {
  id: string;
  label: string;
  targetFileId: string | null;
  clientSupportsElicitation: boolean;
}

/**
 * Daemon-wide table of agent sessions. Each session's sticky target is its
 * own, so two agents in two files never trample each other. Survives a
 * handover via export()/import().
 */
export class SessionRegistry {
  private sessions = new Map<string, Session>();
  private targetListeners = new Map<string, Set<(fileId: string | null) => void>>();

  /** `id` lets a shim keep its identity across relinks and handovers. */
  create(label: string, id: string = randomUUID()): Session {
    const session: Session = { id, label, targetFileId: null, clientSupportsElicitation: false };
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  remove(id: string): void {
    this.sessions.delete(id);
  }

  /** Set (or re-announce) a session's target; listeners hear every call. */
  setTarget(id: string, fileId: string | null): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.targetFileId = fileId;
    for (const cb of this.targetListeners.get(id) ?? []) cb(fileId);
  }

  /** Hear target changes of one session (the daemon tells its shim). */
  onTargetChange(id: string, cb: (fileId: string | null) => void): () => void {
    let set = this.targetListeners.get(id);
    if (!set) this.targetListeners.set(id, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0) this.targetListeners.delete(id);
    };
  }

  /** Labels of the sessions whose sticky target is `fileId`. */
  targetsOf(fileId: string): string[] {
    const labels: string[] = [];
    for (const s of this.sessions.values()) {
      if (s.targetFileId === fileId) labels.push(s.label);
    }
    return labels;
  }

  export(): HandoverState["sessions"] {
    return [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      label: s.label,
      targetFileId: s.targetFileId,
    }));
  }

  /** Sessions carried over by a handover; their shims re-attach by id. */
  import(sessions: HandoverState["sessions"]): void {
    for (const s of sessions) {
      const session = this.create(s.label, s.sessionId);
      session.targetFileId = s.targetFileId;
    }
  }
}
