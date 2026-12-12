import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";

const DEFAULT_MAX = 800;
// ~0x8000 bytes, but a multiple of 3 so the per-chunk base64 strings concatenate without mid-stream padding.
const CHUNK = 0x7ffe;

function clampSize(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : DEFAULT_MAX;
  return Math.min(1600, Math.max(100, n));
}

function pageOf(n: BaseNode): PageNode | null {
  let cur: BaseNode | null = n;
  while (cur && cur.type !== "PAGE") cur = cur.parent;
  return cur as PageNode | null;
}

// Read-only: never moves the user's page, selection or viewport. Loads only the node's own page.
registerOperation({
  manifest: {
    name: "screenshot",
    editors: ALL_EDITORS,
    kind: "read" as const,
    nodeScope: false as const,
    description: "Render a node (or the first selected node) as a PNG image the agent can look at.",
    category: "export" as const,
    params: {
      node_id: {
        type: "string",
        required: false,
        description: "Node to render. Defaults to the first selected node.",
      },
      max_size: {
        type: "number",
        required: false,
        description: "Longest side in px, 100-1600 (default 800).",
      },
    },
    returns: "{ node_id, name, width, height, bytes, _image } | { error, _hint }",
  },
  async execute(ctx: OperationContext) {
    if (!ctx.imagesSupported) {
      // A beta.3 daemon would hand the agent the base64 PNG as text.
      return { error: "daemon_too_old", _hint: "Update PluginOS: run npx pluginos doctor." };
    }
    const f = ctx.figma;
    let node: BaseNode | null;
    if (typeof ctx.params.node_id === "string" && ctx.params.node_id) {
      node = await f.getNodeByIdAsync(ctx.params.node_id);
      if (!node) {
        return {
          error: "not_found",
          _hint: `No node found for: ${ctx.params.node_id}. Pass the id of a node that exists in this file.`,
        };
      }
    } else {
      node = f.currentPage.selection[0] ?? null;
    }
    if (!node) {
      return { error: "no_target", _hint: "Pass node_id, or ask the user to select a layer." };
    }
    const n = node as SceneNode;
    if (typeof n.exportAsync !== "function") {
      return { error: "not_exportable", _hint: "Pass a layer, not a page or the document." };
    }
    // Load the node's own page before measuring it.
    const page = pageOf(n);
    if (page) await page.loadAsync();

    const width = (n as { width?: number }).width ?? 0;
    const height = (n as { height?: number }).height ?? 0;
    if (!(width > 0) || !(height > 0)) {
      return { error: "empty_node", _hint: "The node has no size, so there is nothing to render." };
    }

    // Never upscale: a node smaller than max_size renders at its own size.
    const value = Math.min(clampSize(ctx.params.max_size), Math.ceil(Math.max(width, height)));
    const constraint =
      width >= height ? ({ type: "WIDTH", value } as const) : ({ type: "HEIGHT", value } as const);
    const bytes = await n.exportAsync({ format: "PNG", constraint });

    let data = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      data += f.base64Encode(bytes.subarray(i, i + CHUNK));
    }
    return {
      node_id: n.id,
      name: n.name,
      width,
      height,
      bytes: bytes.length,
      _image: { data, mimeType: "image/png" },
    };
  },
});
