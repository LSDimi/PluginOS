import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";

// --- audit_text_styles ---
registerOperation({
  manifest: {
    name: "audit_text_styles",
    kind: "read" as const,
    description:
      "Audit all text nodes for style consistency. Reports font family, size, weight, and line height usage with counts. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "typography" as const,
    defaultScope: "selection",
    params: {
      scope: { type: "string", required: false, description: "'selection' (default) or 'page'" },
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
      "{ styles: Array<{font, size, weight, lineHeight, count}>, total_text_nodes, unique_styles, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    var { nodes, MAX_RESULTS, figma } = ctx;
    var textNodes = nodes.filter(function (n) {
      return n.type === "TEXT";
    }) as TextNode[];

    var styleMap = new Map<
      string,
      {
        font: string;
        size: number | string;
        weight: number | string;
        lineHeight: string;
        count: number;
      }
    >();

    var scan = await budgetedScan(
      textNodes,
      function (node) {
        var fontName = node.fontName;
        var font = fontName === figma.mixed ? "mixed" : fontName.family;
        var size: number | string = node.fontSize === figma.mixed ? "mixed" : node.fontSize;
        var weight: number | string = fontName === figma.mixed ? "mixed" : fontName.style;
        var lh = node.lineHeight;
        var lineHeight = "auto";
        if (lh !== figma.mixed) {
          if (lh.unit === "AUTO") lineHeight = "auto";
          else if (lh.unit === "PIXELS") lineHeight = lh.value + "px";
          else if (lh.unit === "PERCENT") lineHeight = lh.value + "%";
        } else {
          lineHeight = "mixed";
        }

        var key = font + "|" + size + "|" + weight + "|" + lineHeight;
        var entry = styleMap.get(key) || {
          font: font,
          size: size,
          weight: weight,
          lineHeight: lineHeight,
          count: 0,
        };
        entry.count++;
        styleMap.set(key, entry);
      },
      scanOptions(ctx)
    );

    var styles = Array.from(styleMap.values()).sort(function (a, b) {
      return b.count - a.count;
    });
    return {
      styles: styles.slice(0, MAX_RESULTS),
      total_text_nodes: textNodes.length,
      unique_styles: styles.length,
      ...partialFields(scan),
      summary:
        textNodes.length + " text nodes using " + styles.length + " unique style combinations.",
    };
  },
});

// --- list_fonts ---
registerOperation({
  manifest: {
    name: "list_fonts",
    kind: "read" as const,
    description: "List all fonts used in the file with usage counts.",
    category: "typography" as const,
    params: {
      scope: { type: "string", required: false, description: "'page' (default) or 'selection'" },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
    },
    returns:
      "{ fonts: Array<{family, styles, count (text nodes using it)}>, total_fonts, summary }",
  },
  async execute(ctx: OperationContext) {
    var { nodes, figma } = ctx;
    var textNodes = nodes.filter(function (n) {
      return n.type === "TEXT";
    }) as TextNode[];

    var fontMap = new Map<string, { family: string; styles: Set<string>; count: number }>();

    for (var i = 0; i < textNodes.length; i++) {
      var node = textNodes[i];
      // A text with several fonts lists each of its fonts (per text segment).
      var names: FontName[] = [];
      if (node.fontName === figma.mixed) {
        try {
          var segs = node.getStyledTextSegments(["fontName"]);
          for (var s = 0; s < segs.length; s++) names.push(segs[s].fontName);
        } catch {
          // A text whose segments cannot be read is skipped.
        }
      } else {
        names.push(node.fontName as FontName);
      }
      var counted = new Set<string>();
      for (var k = 0; k < names.length; k++) {
        var fontName = names[k];
        var entry = fontMap.get(fontName.family) || {
          family: fontName.family,
          styles: new Set<string>(),
          count: 0,
        };
        entry.styles.add(fontName.style);
        // A text counts once per family, however many segments use it.
        if (!counted.has(fontName.family)) {
          entry.count++;
          counted.add(fontName.family);
        }
        fontMap.set(fontName.family, entry);
      }
    }

    var fonts = Array.from(fontMap.values())
      .map(function (f) {
        return { family: f.family, styles: Array.from(f.styles), count: f.count };
      })
      .sort(function (a, b) {
        return b.count - a.count;
      });

    return {
      fonts: fonts,
      total_fonts: fonts.length,
      summary: fonts.length + " font families across " + textNodes.length + " text nodes.",
    };
  },
});
