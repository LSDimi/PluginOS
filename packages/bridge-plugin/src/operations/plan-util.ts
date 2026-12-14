// Helpers for write ops' plan(): which pages a set of nodes lives on (loading
// those pages, never figma.loadAllPagesAsync), and the plan object itself.
import type { OperationPlan } from "@pluginos/shared";
import type { OperationContext } from "./context";

/** The page a node lives on, or null (detached or not a scene node). */
export function pageOf(node: any): any {
  let n = node;
  while (n && n.type !== "PAGE") n = n.parent;
  return n ?? null;
}

/**
 * True when `node` sits inside an instance (an instance itself is not).
 * Figma refuses remove() and x/y on such a layer; renames, resize(), text
 * and effects are allowed as overrides.
 */
export function insideInstance(node: any): boolean {
  let n = node ? node.parent : null;
  while (n && n.type !== "PAGE") {
    if (n.type === "INSTANCE") return true;
    n = n.parent;
  }
  return false;
}

/** A layer a write skipped, and why. */
export interface SkippedLayer {
  nodeId: string;
  nodeName: string;
  reason: string;
}

/** The skipped entry for a layer inside an instance. */
export function skippedInInstance(node: any): SkippedLayer {
  return { nodeId: node.id, nodeName: node.name, reason: "inside an instance" };
}

/**
 * Load the pages `nodes` live on (other than the current page) so their
 * properties can be read; returns their ids in first-seen order.
 */
export async function loadPagesOf(figma: any, nodes: readonly any[]): Promise<string[]> {
  const ids: string[] = [];
  for (const node of nodes) {
    const page = pageOf(node);
    if (!page || ids.indexOf(page.id) !== -1) continue;
    ids.push(page.id);
    if (page !== figma.currentPage && typeof page.loadAsync === "function") {
      await page.loadAsync();
    }
  }
  return ids;
}

/** Nodes resolved from `params.node_ids`; empty when the caller passed none. */
export function nodesFromIds(ctx: OperationContext): readonly SceneNode[] {
  const ids = ctx.params.node_ids;
  return Array.isArray(ids) && ids.length > 0 ? ctx.nodes : [];
}

function pagesText(n: number): string {
  return n + " page" + (n === 1 ? "" : "s");
}

/**
 * Build a plan over `nodes` (pages already loaded by the caller or loaded
 * here). `verb` and `noun` make the summary: "Rename 30 layers on 1 page."
 */
export async function planOver(
  ctx: OperationContext,
  nodes: readonly any[],
  verb: string,
  noun: string,
  sample?: (node: any) => unknown
): Promise<OperationPlan> {
  const pageIds = await loadPagesOf(ctx.figma, nodes);
  const pick = sample ?? ((n: any) => ({ id: n.id, name: n.name }));
  return {
    nodeIds: nodes.map((n) => n.id),
    pageIds,
    summary: verb + " " + nodes.length + " " + noun + " on " + pagesText(pageIds.length) + ".",
    sample: nodes.slice(0, 5).map(pick),
  };
}
