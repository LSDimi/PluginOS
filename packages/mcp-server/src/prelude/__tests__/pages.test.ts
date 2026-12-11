import { describe, it, expect, vi } from "vitest";
import vm from "node:vm";
import { wrapScript } from "../index.js";

function mkPage(name: string) {
  return { name, type: "PAGE", loadAsync: vi.fn(async () => {}) };
}

async function runUser(figma: object, userJs: string): Promise<any> {
  const ctx: Record<string, unknown> = { figma, console };
  vm.createContext(ctx);
  const { wrapped } = wrapScript(`${userJs}\nglobalThis.__out = out;`);
  await vm.runInContext(`(async()=>{${wrapped}})()`, ctx);
  return ctx.__out;
}

describe("PluginOS page helpers", () => {
  it("allPages loads each page once, in order, never loadAllPagesAsync", async () => {
    const pages = [mkPage("A"), mkPage("B"), mkPage("C")];
    const order: string[] = [];
    pages.forEach((p) =>
      p.loadAsync.mockImplementation(async () => {
        order.push(p.name);
      })
    );
    const loadAll = vi.fn();
    const figma = { root: { children: pages }, loadAllPagesAsync: loadAll };
    const out = await runUser(figma, `const out = (await PluginOS.allPages()).map(p => p.name);`);
    expect(out).toEqual(["A", "B", "C"]);
    expect(order).toEqual(["A", "B", "C"]);
    for (const p of pages) expect(p.loadAsync).toHaveBeenCalledTimes(1);
    expect(loadAll).not.toHaveBeenCalled();
  });

  it("pageByName loads only the case-insensitive match", async () => {
    const pages = [mkPage("Cover"), mkPage("Library"), mkPage("Icons")];
    const figma = { root: { children: pages } };
    const out = await runUser(
      figma,
      `const p = await PluginOS.pageByName("lIbRaRy"); const out = p && p.name;`
    );
    expect(out).toBe("Library");
    expect(pages[1].loadAsync).toHaveBeenCalledTimes(1);
    expect(pages[0].loadAsync).not.toHaveBeenCalled();
    expect(pages[2].loadAsync).not.toHaveBeenCalled();
  });

  it("pageByName returns null when nothing matches", async () => {
    const figma = { root: { children: [mkPage("A")] } };
    const out = await runUser(figma, `const out = await PluginOS.pageByName("zzz");`);
    expect(out).toBeNull();
  });
});
