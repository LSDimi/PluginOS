import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { checkSpacing } from "./checks/spacing";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";

// --- audit_spacing ---
registerOperation({
  manifest: {
    name: "audit_spacing",
    kind: "read" as const,
    description:
      "Audit spacing values (padding, gap, item spacing) across auto-layout frames. Reports non-standard values. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "layout" as const,
    defaultScope: "selection",
    params: {
      allowed_values: {
        type: "string[]",
        required: false,
        description: "Allowed spacing values (e.g., ['0','4','8','12','16','24','32','48'])",
      },
      base_unit: {
        type: "number",
        required: false,
        description:
          "Grid base unit; values not multiples of it are flagged (default: 8). Ignored if allowed_values is given.",
      },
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
      "{ violations: Array<{nodeId, nodeName, property, value}>, unique_values, total_violations, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const { nodes, params, MAX_RESULTS } = ctx;
    const allowed = params.allowed_values ? (params.allowed_values as string[]).map(Number) : null;
    const baseUnit =
      params.base_unit !== undefined && params.base_unit !== null ? Number(params.base_unit) : 8;

    const allValues = new Set<number>();
    const violations: Array<{
      nodeId: string;
      nodeName: string;
      property: string;
      value: number;
    }> = [];

    const scan = await budgetedScan(
      nodes,
      (node) => {
        // In allowed-list (legacy) mode, disable grid violations (baseUnit 0).
        const r = checkSpacing(node, allowed ? 0 : baseUnit);
        for (const e of r.entries) {
          allValues.add(e.value);
          if (allowed && !allowed.includes(e.value)) {
            violations.push({
              nodeId: node.id,
              nodeName: node.name,
              property: e.property,
              value: e.value,
            });
          }
        }
        if (!allowed) {
          for (const f of r.violations) {
            violations.push({
              nodeId: f.nodeId,
              nodeName: f.nodeName,
              property: (f.meta as any).property,
              value: (f.meta as any).value,
            });
          }
        }
      },
      scanOptions(ctx)
    );

    const sortedValues = Array.from(allValues).sort((a, b) => a - b);

    return {
      violations: violations.slice(0, MAX_RESULTS),
      total_violations: violations.length,
      unique_values: sortedValues,
      ...partialFields(scan),
      summary: allowed
        ? `Found ${violations.length} non-standard spacing values (allowed-list mode). Unique values: ${sortedValues.join(", ")}`
        : `Found ${violations.length} off-grid spacing values (base unit ${baseUnit}). Unique values: ${sortedValues.join(", ")}`,
    };
  },
});
