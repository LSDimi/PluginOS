import { randomUUID } from "node:crypto";
import type { HandoverState } from "../agent/protocol.js";

/** One attached agent: its label (shown to people) and its own target file. */
export interface Session {
  id: string;
  label: string;
  targetFileId: string | null;
  /** The target's name when it was chosen (or last confirmed): a file that
   *  later shows up under the same id with another name on a new plugin
   *  connection may be a duplicate, so writes stop until it is re-chosen. */
  targetFileName?: string | null;
  /** The bridge connection the target was last seen on (null: not yet seen
   *  by this daemon, e.g. restored from the shim or a handover). */
  targetConnId?: number | null;
  clientSupportsElicitation: boolean;
}

/**
 * Daemon-wide table of agent sessions. Each session's sticky target is its
 * own, so two agents in two files never trample each other. Survives a
 * handover via export()/import().
 */
export class SessionRegistry {
  private sessions = new Map<string, Session>();
  private targetListeners = new Map<
    string,
    Set<(fileId: string | null, fileName: string | null) => void>
  >();

  private changeListeners = new Set<() => void>();

  /** Hear any attach, detach or target change (the panel's session rows). */
  onChange(cb: () => void): () => void {
    this.changeListeners.add(cb);
    return () => this.changeListeners.delete(cb);
  }

  private changed(): void {
    for (const cb of this.changeListeners) cb();
  }

  /** Every attached session, in attach order. */
  list(): Session[] {
    return [...this.sessions.values()];
  }

  /** `id` lets a shim keep its identity across relinks and handovers. */
  create(label: string, id: string = randomUUID()): Session {
    const session: Session = {
      id,
      label,
      targetFileId: null,
      targetFileName: null,
      targetConnId: null,
      clientSupportsElicitation: false,
    };
    this.sessions.set(id, session);
    this.changed();
    return session;
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  remove(id: string): void {
    if (this.sessions.delete(id)) this.changed();
  }

  /**
   * Set (or re-announce) a session's target; listeners hear every call.
   * `fileName` is recorded as the target's identity (null when unknown);
   * `connId` is the bridge connection it was chosen on.
   */
  setTarget(
    id: string,
    fileId: string | null,
    fileName: string | null = null,
    connId: number | null = null
  ): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.targetFileId = fileId;
    s.targetFileName = fileId ? fileName : null;
    s.targetConnId = fileId ? connId : null;
    for (const cb of this.targetListeners.get(id) ?? []) cb(fileId, s.targetFileName);
    this.changed();
  }

  /** Hear target changes of one session (the daemon tells its shim). */
  onTargetChange(
    id: string,
    cb: (fileId: string | null, fileName: string | null) => void
  ): () => void {
    let set = this.targetListeners.get(id);
    if (!set) this.targetListeners.set(id, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
      if (set.size === 0) this.targetListeners.delete(id);
    };
  }

  /** Labels of the sessions other than `sessionId` whose sticky target is `fileId`. */
  targetedByOthers(fileId: string, sessionId: string): string[] {
    const labels: string[] = [];
    for (const s of this.sessions.values()) {
      if (s.id !== sessionId && s.targetFileId === fileId) labels.push(s.label);
    }
    return labels;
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
      targetFileName: s.targetFileName ?? null,
    }));
  }

  /** Sessions carried over by a handover; their shims re-attach by id. */
  import(sessions: HandoverState["sessions"]): void {
    for (const s of sessions) {
      const session = this.create(s.label, s.sessionId);
      session.targetFileId = s.targetFileId;
      session.targetFileName = s.targetFileId ? (s.targetFileName ?? null) : null;
    }
  }
}
