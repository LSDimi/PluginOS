import type { CheckFinding } from "./types";

export function collectInstanceComponentNames(nodes: readonly SceneNode[]): Set<string> {
  const names = new Set<string>();
  for (const node of nodes) {
    if (node.type === "INSTANCE") names.add(node.name);
  }
  return names;
}

/**
 * A FRAME detached from a component. Figma's `detachedInfo` (id for a local
 * component, key for a library one) is exact; Figma versions without it fall
 * back to the heuristic: a FRAME named like a live instance.
 */
export function checkDetached(node: SceneNode, instanceNames: Set<string>): CheckFinding[] {
  if (node.type !== "FRAME") return [];
  const parentName = (node.parent && node.parent.name) || "root";
  let info: DetachedInfo | null | undefined;
  try {
    info = (node as FrameNode).detachedInfo;
  } catch {
    info = undefined;
  }
  if (info !== undefined) {
    if (info === null) return [];
    const detachedFrom = info.type === "local" ? info.componentId : info.componentKey;
    return [
      {
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        check: "detached",
        detail: `Frame detached from ${info.type} component ${detachedFrom}`,
        meta: { parentName, detachedFrom, source: "detachedInfo" },
      },
    ];
  }
  if (!instanceNames.has(node.name)) return [];
  return [
    {
      nodeId: node.id,
      nodeName: node.name,
      nodeType: node.type,
      check: "detached",
      detail: `Frame named like instance component "${node.name}"`,
      meta: { parentName, source: "name" },
    },
  ];
}
