import { describe, it, expect, vi, beforeEach } from "vitest";

function makeFigma(editorPreferences: unknown) {
  const posted: unknown[] = [];
  const handlers: Record<string, () => void> = {};
  const figma = {
    showUI: vi.fn(),
    ui: { postMessage: (m: unknown) => posted.push(m), onmessage: null },
    on: (ev: string, cb: () => void) => {
      handlers[ev] = cb;
    },
    root: { name: "f" },
    currentPage: { selection: [], name: "p" },
    editorPreferences,
    mixed: Symbol("mixed"),
    clientStorage: {
      getAsync: async () => undefined,
      setAsync: vi.fn(async () => {}),
    },
    fileKey: "k",
    command: "",
  };
  (globalThis as unknown as Record<string, unknown>).figma = figma;
  (globalThis as unknown as Record<string, unknown>).__html__ = "";
  return { posted, handlers, figma };
}

const themeMsgs = (posted: unknown[]) =>
  posted.filter((m) => (m as { type?: string }).type === "THEME_CHANGE");

describe("code.ts sendTheme", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("posts no THEME_CHANGE when editorPreferences is undefined", async () => {
    const { posted, handlers } = makeFigma(undefined);
    await import("../code");
    handlers.themechange?.();
    expect(themeMsgs(posted)).toEqual([]);
  });

  it("posts no THEME_CHANGE for a system theme", async () => {
    const { posted } = makeFigma({ theme: "system" });
    await import("../code");
    expect(themeMsgs(posted)).toEqual([]);
  });

  it("forwards an explicit dark or light theme", async () => {
    const { posted } = makeFigma({ theme: "dark" });
    await import("../code");
    expect(themeMsgs(posted)).toEqual([{ type: "THEME_CHANGE", theme: "dark" }]);
  });

  it("stores the UI's theme report in clientStorage for diagnostics", async () => {
    const { figma } = makeFigma(undefined);
    await import("../code");
    const onmessage = (figma.ui as unknown as { onmessage: (m: unknown) => Promise<void> })
      .onmessage;
    await onmessage({ type: "UI_THEME", theme: "dark", source: "bootloader", extra: 1 });
    expect(figma.clientStorage.setAsync).toHaveBeenCalledWith(
      "pos_ui_theme",
      expect.objectContaining({ theme: "dark", source: "bootloader" })
    );
  });
});
