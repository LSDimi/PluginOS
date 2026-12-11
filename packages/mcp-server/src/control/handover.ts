import type { DiscoveryInfo } from "@pluginos/shared";
import { parseAgentMessage, type HandoverState } from "../agent/protocol.js";
import { probeControl } from "./control-port.js";

export const IDLE_POLL_MS = 250;
export const IDLE_GIVE_UP_MS = 60_000;
/** How long the offered shim has to acknowledge HANDOVER_STATE. */
export const ACK_TIMEOUT_MS = 5_000;
/** How long the old daemon waits for the new one's /pluginos before rebinding. */
export const NEW_DAEMON_WAIT_MS = 3_000;
const NEW_DAEMON_POLL_MS = 100;
/** After handing over, how long calls already in flight may keep running on
 *  the old bridge before the old daemon tears down anyway. */
export const DRAIN_MAX_MS = 60_000;
/** Slow re-check of an aborted handover while a newer shim stays attached. */
export const HANDOVER_RECHECK_MS = 60_000;

interface ParsedVersion {
  core: [number, number, number];
  pre: string[];
}

function parseVersion(v: string): ParsedVersion {
  const [main, ...rest] = v.trim().replace(/^v/, "").split("+")[0].split("-");
  const pre = rest.length > 0 ? rest.join("-").split(".") : [];
  const nums = main.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return { core: [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0], pre };
}

function cmp(a: number, b: number): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semver precedence, including prerelease identifiers (build metadata ignored). */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    const c = cmp(va.core[i], vb.core[i]);
    if (c !== 0) return c;
  }
  // A release outranks any prerelease of the same core version.
  if (va.pre.length === 0 && vb.pre.length === 0) return 0;
  if (va.pre.length === 0) return 1;
  if (vb.pre.length === 0) return -1;
  const n = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < n; i++) {
    const x = va.pre[i];
    const y = vb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    let c: -1 | 0 | 1;
    if (xNum && yNum) c = cmp(Number(x), Number(y));
    else if (xNum) c = -1;
    else if (yNum) c = 1;
    else c = x < y ? -1 : x > y ? 1 : 0;
    if (c !== 0) return c;
  }
  return 0;
}

/** True only when the attaching shim is strictly newer than the daemon. */
export function shouldHandOver(daemonVersion: string, shimVersion: string): boolean {
  return compareVersions(shimVersion, daemonVersion) === 1;
}

/** The slice of a ws socket the coordinator needs (eases testing). */
export interface HandoverSocket {
  send(data: string): void;
  on(event: "message", cb: (data: Buffer | string) => void): unknown;
  off(event: "message", cb: (data: Buffer | string) => void): unknown;
}

export interface HandoverDeps {
  /** No request in flight and write queues drained. */
  isIdle(): boolean;
  exportState(): HandoverState["sessions"];
  /** Plans awaiting an apply (carried so they survive the handover). */
  exportPlans?(): NonNullable<HandoverState["plans"]>;
  /** Stop accepting on the control and plugin ports (existing sockets stay). */
  closeListeners(): Promise<void>;
  /** Re-listen after a failed handover; the caller stays daemon. */
  rebind(): Promise<void>;
  /** Control port the new daemon must answer on. */
  controlPort: number;
  /** Injectable for tests; defaults to probeControl. */
  probe?: (port: number, timeoutMs?: number) => Promise<DiscoveryInfo | "foreign" | null>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Old-daemon side of an idle handover:
 * wait for idle → HANDOVER_OFFER + HANDOVER_STATE → shim acks with
 * HANDOVER_DONE → release listeners → new daemon's /pluginos must answer
 * within 3 s, else rebind and stay daemon ("aborted").
 */
export class HandoverCoordinator {
  constructor(private deps: HandoverDeps) {}

  async offerTo(agentSocket: HandoverSocket): Promise<"done" | "aborted"> {
    const idleDeadline = Date.now() + IDLE_GIVE_UP_MS;
    while (!this.deps.isIdle()) {
      if (Date.now() >= idleDeadline) return "aborted";
      await sleep(IDLE_POLL_MS);
    }

    const acked = this.awaitAck(agentSocket);
    try {
      agentSocket.send(JSON.stringify({ type: "HANDOVER_OFFER" }));
      const state: HandoverState = { type: "HANDOVER_STATE", sessions: this.deps.exportState() };
      if (this.deps.exportPlans) state.plans = this.deps.exportPlans();
      agentSocket.send(JSON.stringify(state));
    } catch {
      acked.cancel();
      return "aborted";
    }
    if (!(await acked.promise)) return "aborted";

    await this.deps.closeListeners();
    if (await this.newDaemonAnswers()) return "done";
    await this.deps.rebind();
    return "aborted";
  }

  private awaitAck(socket: HandoverSocket): { promise: Promise<boolean>; cancel(): void } {
    let finish: (ok: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      const onMessage = (data: Buffer | string): void => {
        if (parseAgentMessage(data.toString())?.type === "HANDOVER_DONE") finish(true);
      };
      const timer = setTimeout(() => finish(false), ACK_TIMEOUT_MS);
      finish = (ok) => {
        clearTimeout(timer);
        socket.off("message", onMessage);
        resolve(ok);
      };
      socket.on("message", onMessage);
    });
    return { promise, cancel: () => finish(false) };
  }

  private async newDaemonAnswers(): Promise<boolean> {
    const probe = this.deps.probe ?? probeControl;
    const deadline = Date.now() + NEW_DAEMON_WAIT_MS;
    while (Date.now() < deadline) {
      const info = await probe(this.deps.controlPort, 250);
      if (info !== null && info !== "foreign") return true;
      await sleep(NEW_DAEMON_POLL_MS);
    }
    return false;
  }
}
