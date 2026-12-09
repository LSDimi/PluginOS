import { PLUGINOS_PROTOCOL, type DiscoveryInfo } from "@pluginos/shared";
import { probeControl } from "./control/control-port.js";

export type RoleDecision =
  | { mode: "attach"; port: number; info: DiscoveryInfo }
  | { mode: "host" }
  | { mode: "incompatible"; info: DiscoveryInfo }
  | { mode: "foreign"; port: number };

export interface DecideRoleOptions {
  controlPort: number;
  /** Injectable for tests; defaults to probeControl. */
  probe?: (port: number, timeoutMs?: number) => Promise<DiscoveryInfo | "foreign" | null>;
}

/** Second look before calling a listener foreign: a live daemon whose event
 *  loop is briefly busy must not be mistaken for an unrelated server. */
const FOREIGN_RECHECK_TIMEOUT_MS = 1500;

/**
 * Who holds the control port decides the role:
 * - nobody → host (try to bind it; the bind itself is the tie-breaker);
 * - a PluginOS daemon with the same protocol → attach, whatever the package
 *   versions;
 * - a PluginOS daemon with another protocol → incompatible (never start a
 *   competing daemon);
 * - anything else → foreign (reported, never worked around).
 */
export async function decideRole(opts: DecideRoleOptions): Promise<RoleDecision> {
  const probe = opts.probe ?? probeControl;
  let live = await probe(opts.controlPort);
  if (live === "foreign") live = await probe(opts.controlPort, FOREIGN_RECHECK_TIMEOUT_MS);
  if (live === null) return { mode: "host" };
  if (live === "foreign") return { mode: "foreign", port: opts.controlPort };
  if (live.protocol === PLUGINOS_PROTOCOL) {
    return { mode: "attach", port: opts.controlPort, info: live };
  }
  return { mode: "incompatible", info: live };
}
