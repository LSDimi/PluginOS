import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { withHint } from "@pluginos/shared";
import { checkStyleBinding } from "./checks/style";
import { collectInstanceComponentNames, checkDetached } from "./checks/detached";
import { checkNaming } from "./checks/naming";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";

// --- lint_styles ---
registerOperation({
  manifest: {
    name: "lint_styles",
    kind: "read" as const,
    description:
      "Find layers using local styles instead of library styles, or no style at all. Reports fills, strokes, text styles, and effects that don't reference a shared style. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "lint" as const,
    defaultScope: "selection",
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'selection' (default) or 'page'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      confirm: {
        type: "boolean",
        required: false,
        description:
          "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
      },
      start: START_PARAM,
    },
    returns:
      "{ total_nodes, issues: Array<{nodeId, nodeName, nodeType, issue, binding}>, total_issues, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    var { nodes, MAX_RESULTS } = ctx;

    const issues: Array<{
      nodeId: string;
      nodeName: string;
      nodeType: string;
      issue: string;
      binding: "raw";
    }> = [];

    const scan = await budgetedScan(
      nodes,
      (node) => {
        for (const f of checkStyleBinding(node)) {
          issues.push({
            nodeId: f.nodeId,
            nodeName: f.nodeName,
            nodeType: f.nodeType,
            issue: f.detail,
            binding: "raw",
          });
        }
      },
      scanOptions(ctx)
    );

    const result = {
      total_nodes: nodes.length,
      issues: issues.slice(0, MAX_RESULTS),
      total_issues: issues.length,
      summary: `Scanned ${scan.scanned} of ${nodes.length} nodes. Found ${issues.length} style issues (raw fills/strokes/text/effects; variable- and style-bound properties are not flagged).`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, ["lint_detached", "check_contrast"]);
  },
});

// --- lint_detached ---
registerOperation({
  manifest: {
    name: "lint_detached",
    kind: "read" as const,
    description:
      "Find all frames that were once component instances but have been detached, with the component they came from (Figma's detachedInfo; older Figma versions fall back to matching instance names). Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "lint" as const,
    defaultScope: "selection",
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'selection' (default) or 'page'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      confirm: {
        type: "boolean",
        required: false,
        description:
          "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
      },
      start: START_PARAM,
    },
    returns:
      "{ detached: Array<{nodeId, nodeName, parentName, detachedFrom?, source}>, count, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    var { nodes, params, MAX_RESULTS } = ctx;

    const instanceNames = collectInstanceComponentNames(nodes);
    const detached: Array<{
      nodeId: string;
      nodeName: string;
      parentName: string;
      detachedFrom?: string;
      source: string;
    }> = [];

    const scan = await budgetedScan(
      nodes,
      (node) => {
        for (const f of checkDetached(node, instanceNames)) {
          const meta = f.meta as any;
          detached.push({
            nodeId: f.nodeId,
            nodeName: f.nodeName,
            parentName: meta.parentName,
            ...(meta.detachedFrom ? { detachedFrom: meta.detachedFrom } : {}),
            source: meta.source,
          });
        }
      },
      scanOptions(ctx)
    );

    const result = {
      detached: detached.slice(0, MAX_RESULTS),
      count: detached.length,
      summary: `Found ${detached.length} detached instances on ${(params.scope as string) || "selection"}.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, ["analyze_overrides"]);
  },
});

// --- lint_naming ---
registerOperation({
  manifest: {
    name: "lint_naming",
    kind: "read" as const,
    description:
      "Find layers with default names like 'Frame 1', 'Rectangle 2', 'Group 3' that should be renamed for clarity. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "lint" as const,
    defaultScope: "selection",
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'selection' (default) or 'page'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      confirm: {
        type: "boolean",
        required: false,
        description:
          "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
      },
      start: START_PARAM,
    },
    returns:
      "{ unnamed: Array<{nodeId, nodeName, nodeType}>, count, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    var { nodes, MAX_RESULTS } = ctx;

    const unnamed: Array<{ nodeId: string; nodeName: string; nodeType: string }> = [];
    const scan = await budgetedScan(
      nodes,
      (node) => {
        for (const f of checkNaming(node)) {
          unnamed.push({ nodeId: f.nodeId, nodeName: f.nodeName, nodeType: f.nodeType });
        }
      },
      scanOptions(ctx)
    );

    return {
      unnamed: unnamed.slice(0, MAX_RESULTS),
      count: unnamed.length,
      summary: `Found ${unnamed.length} layers with default names.`,
      ...partialFields(scan),
    };
  },
});
