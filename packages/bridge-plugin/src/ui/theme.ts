/**
 * Theme detection for the bridge plugin UI.
 *
 * Figma sends the current editor theme via figma.editorPreferences.theme in
 * the plugin sandbox; code.ts forwards it to the UI as a postMessage of type
 * THEME_CHANGE on initial load and whenever it changes. This module applies
 * the theme by setting `data-theme="light|dark"` on <html>, which the v4 CSS
 * tokens use to switch palettes.
 */

export type Theme = "light" | "dark";

const VALID: ReadonlySet<Theme> = new Set(["light", "dark"]);

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute("data-theme", theme);
}

export function attachThemeListener(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data?.pluginMessage;
    if (msg?.type !== "THEME_CHANGE") return;
    if (!VALID.has(msg.theme)) return;
    applyTheme(msg.theme as Theme);
  });
}

/** Reads light or dark from a CSS colour (hex or rgb/rgba) by luminance. */
export function themeFromColor(value: string): Theme | undefined {
  const v = String(value ?? "").trim();
  let r: number, g: number, b: number;
  let m: RegExpExecArray | null;
  if ((m = /^#([0-9a-f]{3})$/i.exec(v))) {
    [r, g, b] = [0, 1, 2].map((i) => parseInt(m![1][i] + m![1][i], 16));
  } else if ((m = /^#([0-9a-f]{6})/i.exec(v))) {
    [r, g, b] = [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16));
  } else if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(v))) {
    [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else return undefined;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5 ? "dark" : "light";
}

type CaptureWindow = {
  __POS_FIGMA_THEME__?: unknown;
  __POS_FIGMA_STYLES__?: unknown;
  __POS_FIGMA_STYLE_IDS__?: unknown;
  __POS_FIGMA_CLASS__?: unknown;
};

/**
 * Puts back what the bootloader's document swap dropped: Figma's injected
 * --figma-color-* styles and its figma-* theme class on <html>, so the
 * tokens use Figma's own palette again.
 */
export function restoreFigmaTheme(): void {
  const w = window as unknown as CaptureWindow;
  if (Array.isArray(w.__POS_FIGMA_STYLES__)) {
    const styles: unknown[] = w.__POS_FIGMA_STYLES__;
    const ids: unknown[] = Array.isArray(w.__POS_FIGMA_STYLE_IDS__)
      ? w.__POS_FIGMA_STYLE_IDS__
      : [];
    styles.forEach((css, i) => {
      if (typeof css !== "string") return;
      const el = document.createElement("style");
      el.setAttribute("data-pos-figma-theme", "");
      // Same id as Figma's own element, so a live theme change still finds it.
      const id = ids[i];
      if (typeof id === "string" && id !== "" && !document.getElementById(id)) el.id = id;
      el.textContent = css;
      document.head.appendChild(el);
    });
  }
  if (typeof w.__POS_FIGMA_CLASS__ === "string") {
    for (const c of w.__POS_FIGMA_CLASS__.split(/\s+/)) {
      if (c.startsWith("figma-")) document.documentElement.classList.add(c);
    }
  }
}

export type ThemeSource = "bootloader" | "class" | "variables" | "matchMedia" | "default";

/**
 * Initial theme, in order: the bootloader's captured `__POS_FIGMA_THEME__`
 * (the bootloader swaps the document, which drops Figma's `figma-dark` class),
 * a `figma-dark` / `figma-light` class on <html>, Figma's `--figma-color-bg`,
 * then `prefers-color-scheme`.
 */
export function detectInitialThemeWithSource(): { theme: Theme; source: ThemeSource } {
  const captured = (window as unknown as CaptureWindow).__POS_FIGMA_THEME__;
  if (captured === "dark" || captured === "light") return { theme: captured, source: "bootloader" };
  const cl = document.documentElement.classList;
  if (cl.contains("figma-dark")) return { theme: "dark", source: "class" };
  if (cl.contains("figma-light")) return { theme: "light", source: "class" };
  if (typeof getComputedStyle === "function") {
    const fromVars = themeFromColor(
      getComputedStyle(document.documentElement).getPropertyValue("--figma-color-bg")
    );
    if (fromVars) return { theme: fromVars, source: "variables" };
  }
  if (typeof window.matchMedia === "function") {
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    return { theme: dark ? "dark" : "light", source: "matchMedia" };
  }
  return { theme: "light", source: "default" };
}

export function detectInitialTheme(): Theme {
  return detectInitialThemeWithSource().theme;
}
