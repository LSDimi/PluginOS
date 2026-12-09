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

  setTarget(id: string, fileId: string | null): void {
    const s = this.sessions.get(id);
    if (s) s.targetFileId = fileId;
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
