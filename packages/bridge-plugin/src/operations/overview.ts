// `overview`: a one-call map of the file (pages, components, variables,
// styles). Pages are loaded one at a time with loadAsync (never
// loadAllPagesAsync) and scanned through budgetedScan with a check at every
// page; the user's page, selection and viewport are never touched.
import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";

interface PageSummary {
  id: string;
  name: string;
  top_level: number;
  frames: number;
  components: number;
  component_sets: number;
}

const hasBlur = (style: any): boolean =>
  Array.isArray(style?.effects) &&
  style.effects.some((e: any) => e?.type === "LAYER_BLUR" || e?.type === "BACKGROUND_BLUR");

// FigJam, Slides and Buzz may lack (or refuse) style and variable APIs: zero, never a throw.
async function count(f: (() => Promise<unknown[]>) | undefined): Promise<unknown[]> {
  if (!f) return [];
  try {
    return await f();
  } catch {
    return [];
  }
}

registerOperation({
  manifest: {
    name: "overview",
    editors: ALL_EDITORS,
    kind: "read" as const,
    nodeScope: false as const,
    description:
      "One-call map of the file: pages with frame/component counts, variable collections, and local style counts. Loads pages one at a time; resumable.",
    category: "lint" as const,
    params: {
      start: {
        ...START_PARAM,
        description: "Resume a partial overview at this page index (from next_offset).",
      },
    },
    returns:
      "{ editor_type, file_name, current_page, pages: [{ id, name, top_level, frames, components, component_sets }], variables: { collections: [{ name, modes, count }] }, styles: { paint, text, effect, grid, effect_blur }, partial?, scanned?, total?, next_offset?, _hint?, _next_hints }",
  },
  async execute(ctx: OperationContext) {
    const figma: any = ctx.figma;
    const allPages: any[] = Array.from(figma.root.children);
    const pages: PageSummary[] = [];
    const scan = await budgetedScan(
      allPages as any[],
      async (page: any) => {
        await page.loadAsync();
        const kids: any[] = Array.from(page.children ?? []);
        const defs: any[] =
          typeof page.findAllWithCriteria === "function"
            ? page.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })
            : [];
        pages.push({
          id: page.id,
          name: page.name,
          top_level: kids.length,
          frames: kids.filter((c) => c.type === "FRAME").length,
          components: defs.filter((c) => c.type === "COMPONENT").length,
          component_sets: defs.filter((c) => c.type === "COMPONENT_SET").length,
        });
      },
      { ...scanOptions(ctx), checkInterval: 1 }
    );

    const collections: any[] = await count(
      figma.variables?.getLocalVariableCollectionsAsync?.bind(figma.variables)
    );
    const paint = await count(figma.getLocalPaintStylesAsync?.bind(figma));
    const text = await count(figma.getLocalTextStylesAsync?.bind(figma));
    const effect: any[] = await count(figma.getLocalEffectStylesAsync?.bind(figma));
    const grid = await count(figma.getLocalGridStylesAsync?.bind(figma));

    return {
      editor_type: figma.editorType,
      file_name: figma.root.name,
      current_page: figma.currentPage?.name,
      pages,
      variables: {
        collections: collections.map((c: any) => ({
          name: c.name,
          modes: (c.modes ?? []).map((m: any) => m.name),
          count: (c.variableIds ?? []).length,
        })),
      },
      styles: {
        paint: paint.length,
        text: text.length,
        effect: effect.length,
        grid: grid.length,
        effect_blur: effect.filter(hasBlur).length,
      },
      ...partialFields(scan, "pages"),
      // Both suggestions are Figma-design-only ops.
      ...(figma.editorType === undefined || figma.editorType === "figma"
        ? { _next_hints: ["validate_ds_compliance", "list_variables"] }
        : {}),
    };
  },
});
