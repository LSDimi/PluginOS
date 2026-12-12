import { describe, it, expect } from "vitest";
import {
  ALL_EDITORS,
  hasApi,
  parseJsonParam,
  unsupported,
  writableVariableWidth,
} from "../support";

describe("unsupported", () => {
  it("returns a coded error naming the reason in the hint", () => {
    const out = unsupported("x");
    expect(out.error).toBe("unsupported");
    expect(out.reason).toBe("x");
    expect(out._hint).toBe("This Figma feature is not available in this file or account: x");
  });
});

describe("parseJsonParam", () => {
  it("parses a JSON string", () => {
    expect(parseJsonParam<number[]>("[1,2]", "k")).toEqual({ ok: true, value: [1, 2] });
  });

  it("returns invalid_param for malformed JSON", () => {
    const out = parseJsonParam("{", "k");
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.error).toBe("invalid_param");
    expect(out.error.param).toBe("k");
    expect(out.error.reason.length).toBeGreaterThan(0);
    expect(out.error._hint).toContain("k");
  });

  it("returns invalid_param for undefined and non-string input", () => {
    for (const v of [undefined, 5, { a: 1 }, null]) {
      const out = parseJsonParam(v, "k");
      expect(out.ok).toBe(false);
      if (out.ok) continue;
      expect(out.error.reason).toBe("expected a JSON string");
      expect(out.error.param).toBe("k");
    }
  });
});

describe("hasApi", () => {
  it("is true when every member along the path exists", () => {
    expect(hasApi({ a: { b: () => 1 } }, "a", "b")).toBe(true);
  });

  it("is false when a member is missing or the root is not an object", () => {
    expect(hasApi({}, "a")).toBe(false);
    expect(hasApi({ a: {} }, "a", "b")).toBe(false);
    expect(hasApi(undefined, "a")).toBe(false);
    expect(hasApi(null, "a")).toBe(false);
  });

  it("with an empty path is true for any non-null value", () => {
    expect(hasApi({})).toBe(true);
    expect(hasApi(undefined)).toBe(false);
    expect(hasApi(null)).toBe(false);
  });
});

describe("ALL_EDITORS", () => {
  it("lists the four editors PluginOS 1.0 supports", () => {
    expect(ALL_EDITORS).toEqual(["figma", "figjam", "slides", "buzz"]);
  });
});

describe("writableVariableWidth", () => {
  it("strips points from a preset, keeps them for CUSTOM, and never yields null as a value", () => {
    const pts = [{ position: 0, width: 1 }];
    expect(writableVariableWidth({ widthProfile: "TAPER", variableWidthPoints: pts })).toEqual({
      widthProfile: "TAPER",
    });
    expect(writableVariableWidth({ widthProfile: "CUSTOM", variableWidthPoints: pts })).toEqual({
      widthProfile: "CUSTOM",
      variableWidthPoints: pts,
    });
    expect(writableVariableWidth(null)).toBeNull();
    expect(writableVariableWidth(undefined)).toBeNull();
  });
});
