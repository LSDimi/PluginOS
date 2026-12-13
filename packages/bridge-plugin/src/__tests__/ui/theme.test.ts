// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  applyTheme,
  attachThemeListener,
  detectInitialTheme,
  detectInitialThemeWithSource,
  restoreFigmaTheme,
  themeFromColor,
} from "../../ui/theme";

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

    it("names where the theme came from", () => {
      expect(detectInitialThemeWithSource()).toEqual({ theme: "dark", source: "matchMedia" });
      win.__POS_FIGMA_THEME__ = "dark";
      expect(detectInitialThemeWithSource()).toEqual({ theme: "dark", source: "bootloader" });
    });
  });

  describe("themeFromColor", () => {
    it("reads dark and light from hex and rgb colours", () => {
      expect(themeFromColor("#2c2c2c")).toBe("dark");
      expect(themeFromColor("#fff")).toBe("light");
      expect(themeFromColor("rgb(255, 255, 255)")).toBe("light");
      expect(themeFromColor(" rgba(30, 30, 30, 1) ")).toBe("dark");
    });

    it("returns undefined for an empty or unknown value", () => {
      expect(themeFromColor("")).toBeUndefined();
      expect(themeFromColor("var(--x)")).toBeUndefined();
    });
  });

  describe("restoreFigmaTheme", () => {
    const win = window as unknown as Record<string, unknown>;
    afterEach(() => {
      delete win.__POS_FIGMA_STYLES__;
      delete win.__POS_FIGMA_CLASS__;
      delete win.__POS_FIGMA_STYLE_IDS__;
      document.documentElement.classList.remove("figma-dark", "figma-light");
      document.querySelectorAll("style[data-pos-figma-theme]").forEach((el) => el.remove());
    });

    it("keeps the original style element's id, so Figma's theme updates still find it", () => {
      win.__POS_FIGMA_STYLES__ = [":root { --figma-color-bg: #2c2c2c; }"];
      win.__POS_FIGMA_STYLE_IDS__ = ["figma-style"];
      restoreFigmaTheme();
      expect(document.getElementById("figma-style")?.textContent).toContain("--figma-color-bg");
    });

    it("puts back the Figma variables and theme class the document swap dropped", () => {
      win.__POS_FIGMA_STYLES__ = [":root { --figma-color-bg: #2c2c2c; }"];
      win.__POS_FIGMA_CLASS__ = "figma-dark other";
      restoreFigmaTheme();
      const styles = document.querySelectorAll("style[data-pos-figma-theme]");
      expect(styles.length).toBe(1);
      expect(styles[0].textContent).toContain("--figma-color-bg");
      expect(document.documentElement.classList.contains("figma-dark")).toBe(true);
      expect(document.documentElement.classList.contains("other")).toBe(false);
    });

    it("does nothing without a capture", () => {
      restoreFigmaTheme();
      expect(document.querySelectorAll("style[data-pos-figma-theme]").length).toBe(0);
    });
  });
});
