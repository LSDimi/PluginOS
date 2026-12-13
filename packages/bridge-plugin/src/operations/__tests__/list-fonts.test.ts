import { describe, it, expect, beforeEach } from "vitest";
import { getOperation } from "../registry";
import "../index";

const mixed = Symbol("mixed");
beforeEach(() => {
  (globalThis as any).figma = { mixed };
});

const text = (fontName: any, segments?: Array<{ fontName: any }>): any => ({
  type: "TEXT",
  fontName,
  getStyledTextSegments: () => segments ?? [{ fontName }],
});

describe("list_fonts", () => {
  it("counts each family and style inside a text with mixed fonts", async () => {
    const nodes = [
      text({ family: "Inter", style: "Regular" }),
      text({ family: "Georgia", style: "Regular" }),
      text(mixed, [
        { fontName: { family: "Inter", style: "Regular" } },
        { fontName: { family: "Inter", style: "Bold" } },
      ]),
    ];
    const r: any = await getOperation("list_fonts")!.execute({
      nodes,
      params: {},
      figma: (globalThis as any).figma,
    } as any);
    const inter = r.fonts.find((f: any) => f.family === "Inter");
    expect(inter.count).toBe(2);
    expect(inter.styles.sort()).toEqual(["Bold", "Regular"]);
    expect(r.fonts.find((f: any) => f.family === "mixed")).toBeUndefined();
    expect(r.total_fonts).toBe(2);
  });
});
