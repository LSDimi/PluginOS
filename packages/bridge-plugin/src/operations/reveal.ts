import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";

// The only built-in op allowed to move the user's page, selection or viewport.
// The server only forwards it to the file the user is currently working in.
registerOperation({
  manifest: {
    name: "reveal",
    editors: ALL_EDITORS,
    kind: "read" as const,
    description: "Show nodes to the user. Only when the user asked to see something.",
    category: "collab" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Ids of the nodes to select and scroll into view.",
      },
    },
    returns: "{ revealed: number, page: string }",
  },
  async execute(ctx: OperationContext) {
    const nodes = ctx.nodes;
    if (!Array.isArray(ctx.params.node_ids) || ctx.params.node_ids.length === 0 || !nodes.length) {
      return {
        error:
          ctx.missing.length > 0
            ? `No node found for: ${ctx.missing.join(", ")}`
            : "node_ids is required",
        _hint: "Pass the ids of nodes that exist in this file.",
      };
    }

    // Reveal the nodes that live on the first node's page.
    const pageOf = (n: BaseNode): PageNode | null => {
      let cur: BaseNode | null = n;
      while (cur && cur.type !== "PAGE") cur = cur.parent;
      return cur as PageNode | null;
    };
    const page = pageOf(nodes[0]);
    if (!page) return { error: "Node is not on a page.", _hint: "Pass ids of nodes on a page." };
    const onPage = nodes.filter((n) => pageOf(n) === page);

    if (ctx.figma.currentPage !== page) await ctx.figma.setCurrentPageAsync(page);
    page.selection = onPage;
    ctx.figma.viewport.scrollAndZoomIntoView(onPage);

    const result: Record<string, unknown> = { revealed: onPage.length, page: page.name };
    if (onPage.length < nodes.length) {
      result._hint = `${nodes.length - onPage.length} node(s) on other pages were not revealed.`;
    }
    if (ctx.missing.length) result.missing_node_ids = ctx.missing;
    return result;
  },
});
