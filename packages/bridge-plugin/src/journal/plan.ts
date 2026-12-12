// Plan-then-apply for bulk writes (Task 8). A write op's plan() says which
// nodes and pages it would touch; above the bulk threshold the dispatcher
// returns the plan with a fingerprint of the current values of the op's
// `touches` on those nodes, and the apply re-plans and compares before writing.
import {
  COMPANION_PROPS,
  JOURNALED_PROPS,
  PLAN_SAMPLE_SIZE,
  type JournaledProp,
  type OperationPlan,
  type PlanApply,
  type PlanPayload,
} from "@pluginos/shared";
import { cloneValue, safeRead } from "./journal";

const VALUE_PROPS = new Set<string>(JOURNALED_PROPS);

/**
 * The props a fingerprint reads: the op's journaled value props. Ops that only
 * create or remove nodes have none, so their nodes are fingerprinted by
 * `name` and `visible` (a human edit to a node about to be deleted still
 * makes the plan stale).
 */
export function fingerprintProps(touches: readonly JournaledProp[] | undefined): string[] {
  const props: string[] = [];
  for (const p of touches ?? []) {
    if (!VALUE_PROPS.has(p)) continue;
    if (props.indexOf(p) === -1) props.push(p);
    for (const c of COMPANION_PROPS[p] ?? []) if (props.indexOf(c) === -1) props.push(c);
  }
  return props.length > 0 ? props : ["name", "visible"];
}

/** FNV-1a, 32-bit, as 8 hex digits. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ("0000000" + (h >>> 0).toString(16)).slice(-8);
}

/**
 * Hash the current values of `props` on each node (missing nodes hash as
 * "missing"), and the whole set (ids sorted, so order does not matter).
 */
export async function fingerprintNodes(
  figma: any,
  nodeIds: readonly string[],
  props: readonly string[]
): Promise<{ fingerprint: string; nodes: Record<string, string> }> {
  const nodes: Record<string, string> = {};
  for (const id of nodeIds) {
    const node = await figma.getNodeByIdAsync(id);
    if (!node || safeRead(node, "removed") === true) {
      nodes[id] = "missing";
      continue;
    }
    const values: Record<string, unknown> = {};
    for (const p of props) values[p] = cloneValue(safeRead(node, p), figma.mixed);
    nodes[id] = hashString(JSON.stringify(values));
  }
  const ids = Object.keys(nodes).sort();
  const fingerprint = hashString(ids.map((id) => id + "=" + nodes[id]).join(";"));
  return { fingerprint, nodes };
}

export function toPayload(
  plan: OperationPlan,
  fp: { fingerprint: string; nodes: Record<string, string> }
): PlanPayload {
  return {
    nodeIds: plan.nodeIds,
    pageIds: plan.pageIds,
    summary: plan.summary,
    sample: plan.sample.slice(0, PLAN_SAMPLE_SIZE),
    fingerprint: fp.fingerprint,
    nodeFingerprints: fp.nodes,
  };
}

/** `params._apply` when well formed, else null. */
export function readApply(params: Record<string, unknown>): PlanApply | null {
  const a = params._apply as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object" || typeof a.fingerprint !== "string") return null;
  const out: PlanApply = { fingerprint: a.fingerprint };
  if (a.nodeFingerprints && typeof a.nodeFingerprints === "object") {
    out.nodeFingerprints = a.nodeFingerprints as Record<string, string>;
  }
  return out;
}

/**
 * Null when the re-planned fingerprint matches the planned one; otherwise the
 * PLAN_STALE message naming how many nodes changed and one of them.
 */
export function staleMessage(
  planned: PlanApply,
  now: { fingerprint: string; nodes: Record<string, string> }
): string | null {
  if (planned.fingerprint === now.fingerprint) return null;
  const before = planned.nodeFingerprints;
  let changed: string[];
  if (before) {
    const ids = new Set<string>(Object.keys(before).concat(Object.keys(now.nodes)));
    changed = Array.from(ids).filter((id) => before[id] !== now.nodes[id]);
  } else {
    changed = Object.keys(now.nodes);
  }
  const n = Math.max(changed.length, 1);
  const example = changed.length > 0 ? ` (e.g. ${changed[0]})` : "";
  return (
    `PLAN_STALE: ${n} nodes differ from the plan${example}. ` +
    "Nothing was changed. Re-run the operation for a fresh plan."
  );
}
