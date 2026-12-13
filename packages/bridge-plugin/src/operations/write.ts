import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";
import { nodesFromIds, planOver } from "./plan-util";

// --- create_frame ---
// Also the props the op records in the journal (all but "create").
const CREATE_FRAME_TOUCHES = [
  "create",
  "name",
  "width",
  "height",
  "x",
  "y",
  "layoutMode",
  "primaryAxisSizingMode",
  "counterAxisSizingMode",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "itemSpacing",
  "fills",
] as const;

/** A node that can take children (not an instance's inside), or an error result. */
async function resolveParent(
  figma: PluginAPI,
  id: unknown
): Promise<{ parent: (BaseNode & ChildrenMixin) | null; error?: Record<string, unknown> }> {
  if (typeof id !== "string" || id === "") return { parent: null };
  const node: any = await figma.getNodeByIdAsync(id);
  // Nothing can be added inside an instance (at any depth) or straight into a
  // component set (it holds only variants).
  let inInstance = false;
  for (let cur = node; cur; cur = cur.parent) {
    if (cur.type === "INSTANCE") inInstance = true;
  }
  if (
    !node ||
    typeof node.appendChild !== "function" ||
    inInstance ||
    node.type === "COMPONENT_SET" ||
    node.type === "DOCUMENT"
  ) {
    return {
      parent: null,
      error: {
        error: "invalid_parent",
        _hint: `parent_id ${id} is not a page, section, frame, group or component that can hold children (not an instance or anything inside one, a component set or the document).`,
      },
    };
  }
  return { parent: node };
}

const PARENT_ID_PARAM = {
  type: "string",
  required: false,
  description: "Container to put the new node in (page, section, frame, component)",
} as const;

registerOperation({
  manifest: {
    name: "create_frame",
    kind: "write" as const,
    touches: CREATE_FRAME_TOUCHES,
    description:
      "Create a new frame on the current page, or inside parent_id, with specified dimensions, position, and optional auto-layout.",
    category: "components" as const,
    params: {
      name: { type: "string", required: true, description: "Frame name" },
      width: { type: "number", required: false, description: "Width in px (default: 100)" },
      height: { type: "number", required: false, description: "Height in px (default: 100)" },
      x: { type: "number", required: false, description: "X position (default: 0)" },
      y: { type: "number", required: false, description: "Y position (default: 0)" },
      auto_layout: {
        type: "string",
        required: false,
        description: "'HORIZONTAL', 'VERTICAL', or 'NONE' (default: 'NONE')",
      },
      padding: { type: "number", required: false, description: "Uniform padding (default: 0)" },
      item_spacing: {
        type: "number",
        required: false,
        description: "Gap between children (default: 0)",
      },
      fills: {
        type: "string",
        required: false,
        description: "Hex color for fill, e.g. '#FF0000'",
      },
      parent_id: PARENT_ID_PARAM,
    },
    returns: "{ nodeId, name, summary } or { error: 'invalid_parent', _hint }",
  },
  // One new frame on the current page: never bulk.
  async plan(ctx: OperationContext) {
    return {
      nodeIds: [],
      pageIds: [ctx.figma.currentPage.id],
      summary: "Create 1 frame on 1 page.",
      sample: [{ name: ctx.params.name }],
    };
  },
  async execute(ctx: OperationContext) {
    var { params, figma, hexToRgb, journal } = ctx;
    var target = await resolveParent(figma, params.parent_id);
    if (target.error) return target.error;
    var frame = figma.createFrame();
    if (journal) {
      journal.created(frame.id, frame);
      for (var fp = 0; fp < CREATE_FRAME_TOUCHES.length; fp++) {
        if (CREATE_FRAME_TOUCHES[fp] !== "create") journal.before(frame, CREATE_FRAME_TOUCHES[fp]);
      }
    }
    frame.name = params.name as string;
    frame.resize((params.width as number) || 100, (params.height as number) || 100);
    frame.x = (params.x as number) || 0;
    frame.y = (params.y as number) || 0;

    var layout = (params.auto_layout as string) || "NONE";
    if (layout !== "NONE") {
      frame.layoutMode = layout as "HORIZONTAL" | "VERTICAL";
      frame.primaryAxisSizingMode = "AUTO";
      frame.counterAxisSizingMode = "AUTO";
    }

    if (params.padding) {
      var p = params.padding as number;
      frame.paddingTop = p;
      frame.paddingBottom = p;
      frame.paddingLeft = p;
      frame.paddingRight = p;
    }

    if (params.item_spacing) {
      frame.itemSpacing = params.item_spacing as number;
    }

    if (params.fills) {
      var { r, g, b } = hexToRgb(params.fills as string);
      frame.fills = [{ type: "SOLID", color: { r: r, g: g, b: b } }];
    }

    (target.parent ?? figma.currentPage).appendChild(frame);
    return {
      nodeId: frame.id,
      name: frame.name,
      summary:
        'Created frame "' +
        frame.name +
        '" (' +
        frame.width +
        "x" +
        frame.height +
        ") at (" +
        frame.x +
        ", " +
        frame.y +
        ").",
    };
  },
});

// --- set_fills ---
registerOperation({
  manifest: {
    name: "set_fills",
    kind: "write" as const,
    touches: ["fills"] as const,
    description: "Set the fill color of one or more nodes by ID.",
    category: "colors" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Array of node IDs to update",
      },
      color: {
        type: "string",
        required: true,
        description: "Hex color, e.g. '#3B82F6'",
      },
      opacity: {
        type: "number",
        required: false,
        description: "Fill opacity 0-1 (default: 1)",
      },
    },
    returns: "{ updated, failed, summary }",
  },
  async plan(ctx: OperationContext) {
    var targets = nodesFromIds(ctx).filter(function (n) {
      return "fills" in n;
    });
    return planOver(ctx, targets, "Set fills on", "nodes");
  },
  async execute(ctx: OperationContext) {
    var { params, figma, hexToRgb } = ctx;
    var { r, g, b } = hexToRgb(params.color as string);
    var opacity = params.opacity !== undefined ? (params.opacity as number) : 1;

    var updated = 0;
    var failed = 0;
    for (var i = 0; i < (params.node_ids as string[]).length; i++) {
      var id = (params.node_ids as string[])[i];
      var node = await figma.getNodeByIdAsync(id);
      if (node && "fills" in node) {
        if (ctx.journal) ctx.journal.before(node, "fills");
        (node as GeometryMixin).fills = [
          { type: "SOLID", color: { r: r, g: g, b: b }, opacity: opacity },
        ];
        updated++;
      } else {
        failed++;
      }
    }
    figma.commitUndo();
    return {
      updated: updated,
      failed: failed,
      summary:
        "Set fill to " +
        params.color +
        " on " +
        updated +
        " nodes." +
        (failed ? " " + failed + " nodes not found or not fillable." : ""),
    };
  },
});

// --- set_text ---
// STICKY and SHAPE_WITH_TEXT (FigJam) hold their text in a `.text` sublayer.
function hasTextSublayer(node: any): boolean {
  return !!node && (node.type === "STICKY" || node.type === "SHAPE_WITH_TEXT") && !!node.text;
}

/** Load a text sublayer's fonts; false when mixed fonts cannot be read. */
async function loadSublayerFonts(figma: any, sub: any): Promise<boolean> {
  if (sub.fontName !== figma.mixed) {
    await figma.loadFontAsync(sub.fontName);
    return true;
  }
  if (typeof sub.getStyledTextSegments !== "function") return false;
  var segs = sub.getStyledTextSegments(["fontName"]);
  for (var i = 0; i < segs.length; i++) await figma.loadFontAsync(segs[i].fontName);
  return true;
}

/**
 * A change the journal cannot record: `untracked` where the recorder has it,
 * else the run_operation journal writer's `notJournaled` (same entry field).
 */
function noteUntracked(journal: any, node: any, what: string): void {
  if (!journal) return;
  if (typeof journal.untracked === "function") journal.untracked(node, what);
  else if (typeof journal.notJournaled === "function") journal.notJournaled(what);
}

function isTextTarget(node: any): boolean {
  return node.type === "TEXT" || hasTextSublayer(node);
}

registerOperation({
  manifest: {
    name: "set_text",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: ["characters"] as const,
    description: "Set the text content of one or more text nodes by ID.",
    category: "content" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Array of text node IDs (FigJam stickies and shapes with text too)",
      },
      text: {
        type: "string",
        required: true,
        description: "New text content",
      },
    },
    returns: "{ updated, failed, summary }",
  },
  async plan(ctx: OperationContext) {
    var targets = nodesFromIds(ctx).filter(isTextTarget);
    return planOver(ctx, targets, "Set text on", "text nodes");
  },
  async execute(ctx: OperationContext) {
    var { params, figma } = ctx;
    var updated = 0;
    var failed = 0;
    for (var i = 0; i < (params.node_ids as string[]).length; i++) {
      var id = (params.node_ids as string[])[i];
      var node = await figma.getNodeByIdAsync(id);
      if (node && node.type !== "TEXT" && hasTextSublayer(node)) {
        // FigJam sticky / shape with text: the text lives in a sublayer.
        var sub = (node as any).text;
        if (!(await loadSublayerFonts(figma, sub))) {
          failed++;
          continue;
        }
        // The journal reads node.characters, which a sublayer node lacks: note
        // it as not journaled so revert names the checkpoint instead.
        noteUntracked(ctx.journal, node, "text of " + node.type + " " + node.id);
        sub.characters = params.text as string;
        updated++;
      } else if (node && node.type === "TEXT") {
        var textNode = node as TextNode;
        var fontName = textNode.fontName;
        if (fontName === figma.mixed) {
          var ranges = textNode.getStyledTextSegments(["fontName"]);
          for (var r = 0; r < ranges.length; r++) {
            await figma.loadFontAsync(ranges[r].fontName);
          }
        } else {
          await figma.loadFontAsync(fontName);
        }
        if (ctx.journal) ctx.journal.before(textNode, "characters");
        textNode.characters = params.text as string;
        updated++;
      } else {
        failed++;
      }
    }
    figma.commitUndo();
    return {
      updated: updated,
      failed: failed,
      summary:
        "Set text on " +
        updated +
        " nodes." +
        (failed ? " " + failed + " not found or not text." : ""),
    };
  },
});

// --- move_node ---
registerOperation({
  manifest: {
    name: "move_node",
    kind: "write" as const,
    touches: ["x", "y"] as const,
    description: "Move one or more nodes to a new position.",
    category: "layout" as const,
    params: {
      node_ids: { type: "string[]", required: true, description: "Array of node IDs" },
      x: { type: "number", required: false, description: "New X position" },
      y: { type: "number", required: false, description: "New Y position" },
      dx: { type: "number", required: false, description: "Relative X offset" },
      dy: { type: "number", required: false, description: "Relative Y offset" },
    },
    returns: "{ moved, summary }",
  },
  async plan(ctx: OperationContext) {
    var targets = nodesFromIds(ctx).filter(function (n) {
      return "x" in n;
    });
    return planOver(ctx, targets, "Move", "nodes");
  },
  async execute(ctx: OperationContext) {
    var { params, figma } = ctx;
    var moved = 0;
    for (var i = 0; i < (params.node_ids as string[]).length; i++) {
      var id = (params.node_ids as string[])[i];
      var node = await figma.getNodeByIdAsync(id);
      if (node && "x" in node) {
        var n = node as SceneNode;
        if (ctx.journal) {
          if (params.x !== undefined || params.dx !== undefined) ctx.journal.before(n, "x");
          if (params.y !== undefined || params.dy !== undefined) ctx.journal.before(n, "y");
        }
        if (params.x !== undefined) n.x = params.x as number;
        if (params.y !== undefined) n.y = params.y as number;
        if (params.dx !== undefined) n.x += params.dx as number;
        if (params.dy !== undefined) n.y += params.dy as number;
        moved++;
      }
    }
    figma.commitUndo();
    return { moved: moved, summary: "Moved " + moved + " nodes." };
  },
});

// --- resize_node ---
registerOperation({
  manifest: {
    name: "resize_node",
    kind: "write" as const,
    touches: ["width", "height"] as const,
    description: "Resize one or more nodes to new dimensions.",
    category: "layout" as const,
    params: {
      node_ids: { type: "string[]", required: true, description: "Array of node IDs" },
      width: { type: "number", required: false, description: "New width" },
      height: { type: "number", required: false, description: "New height" },
    },
    returns: "{ resized, summary }",
  },
  async plan(ctx: OperationContext) {
    var targets = nodesFromIds(ctx).filter(function (n) {
      return "resize" in n;
    });
    return planOver(ctx, targets, "Resize", "nodes");
  },
  async execute(ctx: OperationContext) {
    var { params, figma } = ctx;
    var resized = 0;
    for (var i = 0; i < (params.node_ids as string[]).length; i++) {
      var id = (params.node_ids as string[])[i];
      var node = await figma.getNodeByIdAsync(id);
      if (node && "resize" in node) {
        var n = node as SceneNode & { resize(w: number, h: number): void };
        var w = params.width !== undefined ? (params.width as number) : n.width;
        var h = params.height !== undefined ? (params.height as number) : n.height;
        if (ctx.journal) {
          ctx.journal.before(n, "width");
          ctx.journal.before(n, "height");
        }
        n.resize(w, h);
        resized++;
      }
    }
    figma.commitUndo();
    return { resized: resized, summary: "Resized " + resized + " nodes." };
  },
});

// --- delete_node ---
// Pages, the document and the Slides/Buzz canvas grid and its rows are never deleted.
const UNDELETABLE = ["PAGE", "DOCUMENT", "SLIDE_GRID", "SLIDE_ROW"];
function isUndeletable(node: any): boolean {
  return UNDELETABLE.indexOf(node.type as string) !== -1;
}

registerOperation({
  manifest: {
    name: "delete_node",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: ["remove"] as const,
    description:
      "Delete one or more nodes by ID (never pages, the document or a Slides/Buzz grid or row).",
    category: "cleanup" as const,
    params: {
      node_ids: { type: "string[]", required: true, description: "Array of node IDs to delete" },
    },
    returns: "{ deleted, not_found, refused?, summary, _hint? }",
  },
  async plan(ctx: OperationContext) {
    var targets = nodesFromIds(ctx).filter(function (n) {
      return !isUndeletable(n);
    });
    return planOver(ctx, targets, "Delete", "nodes");
  },
  async execute(ctx: OperationContext) {
    var { params, figma } = ctx;
    var deleted = 0;
    var not_found = 0;
    // Pages and the document are never deleted here (like clone_node).
    var refused: string[] = [];
    for (var i = 0; i < (params.node_ids as string[]).length; i++) {
      var id = (params.node_ids as string[])[i];
      var node = await figma.getNodeByIdAsync(id);
      if (node && isUndeletable(node)) {
        refused.push(id);
      } else if (node) {
        if (ctx.journal) ctx.journal.removed(node);
        node.remove();
        deleted++;
      } else {
        not_found++;
      }
    }
    figma.commitUndo();
    var out: Record<string, unknown> = {
      deleted: deleted,
      not_found: not_found,
      summary:
        "Deleted " +
        deleted +
        " nodes." +
        (not_found ? " " + not_found + " not found." : "") +
        (refused.length
          ? " " + refused.length + " refused (page, document or slide grid/row)."
          : ""),
    };
    if (refused.length) {
      out.refused = refused;
      out._hint =
        "delete_node does not delete pages, the document or a Slides/Buzz grid or row; nothing was done to them.";
    }
    return out;
  },
});

// --- clone_node ---
registerOperation({
  manifest: {
    name: "clone_node",
    kind: "write" as const,
    touches: ["create", "x", "y", "name"] as const,
    description:
      "Clone a node and optionally reposition the copy. The copy goes right after the source in the same parent, or into parent_id.",
    category: "components" as const,
    params: {
      node_id: { type: "string", required: true, description: "Node ID to clone" },
      x: { type: "number", required: false, description: "X position of clone" },
      y: { type: "number", required: false, description: "Y position of clone" },
      new_name: { type: "string", required: false, description: "Name for the clone" },
      parent_id: PARENT_ID_PARAM,
    },
    returns: "{ cloneId, cloneName, summary }",
  },
  async plan(ctx: OperationContext) {
    var node = await ctx.figma.getNodeByIdAsync(ctx.params.node_id as string);
    var source = node && node.type !== "DOCUMENT" && node.type !== "PAGE" ? [node] : [];
    return planOver(ctx, source, "Clone", "node");
  },
  async execute(ctx: OperationContext) {
    var { params, figma } = ctx;
    var node = await figma.getNodeByIdAsync(params.node_id as string);
    if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
      return { cloneId: null, cloneName: null, summary: "Node not found or not cloneable." };
    }
    var target = await resolveParent(figma, params.parent_id);
    if (target.error) return target.error;
    var clone = (node as FrameNode).clone();
    if (ctx.journal) {
      // The copy's descendants are recorded so revert can remove them with it.
      ctx.journal.created(clone.id, clone);
      ctx.journal.before(clone, "x");
      ctx.journal.before(clone, "y");
      ctx.journal.before(clone, "name");
    }
    // Figma puts a clone on the current page: move it next to its source
    // (like duplicating in Figma), or into parent_id.
    if (target.parent) {
      target.parent.appendChild(clone);
    } else {
      var srcParent: any = node.parent;
      try {
        if (srcParent && typeof srcParent.insertChild === "function") {
          srcParent.insertChild(srcParent.children.indexOf(node) + 1, clone);
        }
      } catch {
        // A parent that refuses children (inside an instance): the copy stays on the current page.
      }
    }
    if (params.x !== undefined) clone.x = params.x as number;
    if (params.y !== undefined) clone.y = params.y as number;
    if (params.new_name) clone.name = params.new_name as string;
    return {
      cloneId: clone.id,
      cloneName: clone.name,
      summary: 'Cloned "' + node.name + '" → "' + clone.name + '" (' + clone.id + ").",
    };
  },
});
