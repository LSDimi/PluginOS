// Plans of bulk writes (Task 8), kept by the daemon (one store per daemon,
// like the write queue) until applied, for PLAN_TTL_MS. Single use; only the
// session that made a plan can take it. Carried across a handover.
import { randomBytes } from "node:crypto";
import { PLAN_TTL_MS, type PlanPayload } from "@pluginos/shared";
import type { HandoverPlan } from "./agent/protocol.js";

export type Plan = HandoverPlan;

function isPlan(x: unknown): x is Plan {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  const payload = p.plan as Record<string, unknown> | undefined;
  return (
    typeof p.id === "string" &&
    typeof p.sessionId === "string" &&
    typeof p.fileId === "string" &&
    (p.fileName === null || typeof p.fileName === "string") &&
    (p.connId === undefined || p.connId === null || typeof p.connId === "number") &&
    typeof p.op === "string" &&
    typeof p.createdAt === "number" &&
    !!p.params &&
    typeof p.params === "object" &&
    !!payload &&
    typeof payload === "object" &&
    typeof payload.fingerprint === "string" &&
    Array.isArray(payload.nodeIds) &&
    Array.isArray(payload.pageIds)
  );
}

export class PlanStore {
  private plans = new Map<string, Plan>();
  private isSealed = false;

  constructor(
    private now: () => number = Date.now,
    private ttlMs: number = PLAN_TTL_MS
  ) {}

  private expired(p: Plan): boolean {
    return this.now() - p.createdAt > this.ttlMs;
  }

  private prune(): void {
    for (const [id, p] of this.plans) if (this.expired(p)) this.plans.delete(id);
  }

  create(
    sessionId: string,
    fileId: string,
    op: string,
    params: Record<string, unknown>,
    plan: PlanPayload,
    file: { fileName: string | null; connId: number | null } = { fileName: null, connId: null }
  ): string {
    this.prune();
    let id: string;
    do id = "plan_" + randomBytes(4).toString("hex");
    while (this.plans.has(id));
    this.plans.set(id, {
      id,
      sessionId,
      fileId,
      fileName: file.fileName,
      connId: file.connId,
      op,
      params,
      plan,
      createdAt: this.now(),
    });
    return id;
  }

  /**
   * True once the plans were exported for a handover: the new daemon owns
   * them, so this one must neither hand them out nor make new ones (the
   * server tells the agent to retry). Cleared if the handover aborts.
   */
  get sealed(): boolean {
    return this.isSealed;
  }

  seal(): void {
    this.isSealed = true;
  }

  unseal(): void {
    this.isSealed = false;
  }

  /** Single use. Another session's plan is "missing" (and stays for its owner). */
  take(planId: string, sessionId: string): Plan | "expired" | "missing" {
    const p = this.plans.get(planId);
    if (!p || p.sessionId !== sessionId) return "missing";
    this.plans.delete(planId);
    return this.expired(p) ? "expired" : p;
  }

  /** Live plans, for a handover. */
  export(): Plan[] {
    this.prune();
    return Array.from(this.plans.values());
  }

  /** Plans from the previous daemon (or a take to restore); they keep their age. */
  import(plans: unknown[]): void {
    for (const p of plans) {
      if (isPlan(p) && !this.expired(p)) this.plans.set(p.id, p);
    }
  }
}
