// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { applyTheme, attachThemeListener, detectInitialTheme } from "../../ui/theme";

describe("theme detection", () => {
  beforeEach(() => {
    document.documentElement.removeAttribute("data-theme");
  });

  it("applies dark theme when set", () => {
    applyTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("applies light theme when set", () => {
    applyTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("switches when listener receives plugin THEME_CHANGE message", () => {
    attachThemeListener();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { pluginMessage: { type: "THEME_CHANGE", theme: "dark" } },
      })
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores unknown theme values from listener", () => {
    applyTheme("light");
    attachThemeListener();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { pluginMessage: { type: "THEME_CHANGE", theme: "sepia" } },
      })
    );
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  describe("detectInitialTheme", () => {
    const win = window as unknown as Record<string, unknown>;
    const origMatchMedia = window.matchMedia;
    beforeEach(() => {
      delete win.__POS_FIGMA_THEME__;
      document.documentElement.classList.remove("figma-dark", "figma-light");
      window.matchMedia = ((q: string) => ({
        matches: q.includes("dark"),
      })) as typeof window.matchMedia;
    });
    afterEach(() => {
      delete win.__POS_FIGMA_THEME__;
      document.documentElement.classList.remove("figma-dark", "figma-light");
      window.matchMedia = origMatchMedia;
    });

    it("the bootloader global wins over matchMedia", () => {
      win.__POS_FIGMA_THEME__ = "light";
      expect(detectInitialTheme()).toBe("light");
    });

    it("falls back to the figma-dark / figma-light class", () => {
      document.documentElement.classList.add("figma-light");
      expect(detectInitialTheme()).toBe("light");
      document.documentElement.classList.remove("figma-light");
      document.documentElement.classList.add("figma-dark");
      expect(detectInitialTheme()).toBe("dark");
    });

    it("falls back to matchMedia last", () => {
      expect(detectInitialTheme()).toBe("dark");
    });
  });
});
