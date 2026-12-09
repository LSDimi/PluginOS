import { describe, it, expect } from "vitest";
import {
  resolveFileId,
  restampFileId,
  SYNTHETIC_ID_PLUGINDATA,
  VERIFIED_KEY_PLUGINDATA,
  STAMPED_AT_PLUGINDATA,
  STAMPED_NAME_PLUGINDATA,
} from "../utils/file-identity";

function mockFigma(fileKey?: string) {
  const store: Record<string, string> = {};
  return {
    fileKey,
    root: {
      name: "Design file",
      getPluginData: (k: string) => store[k] ?? "",
      setPluginData: (k: string, v: string) => {
        store[k] = v;
      },
    },
    _store: store,
  } as any;
}

describe("resolveFileId (F2a)", () => {
  it("prefers the real fileKey when Figma provides one", () => {
    expect(resolveFileId(mockFigma("realkey123"))).toBe("realkey123");
  });
  it("prefers a verified key from pluginData over synthetic", () => {
    const f = mockFigma(undefined);
    f.root.setPluginData(VERIFIED_KEY_PLUGINDATA, "verifiedABC");
    expect(resolveFileId(f)).toBe("verifiedABC");
  });
  it("generates a synthetic id once and persists it", () => {
    const f = mockFigma(undefined);
    const first = resolveFileId(f);
    expect(first).toMatch(/^syn_[a-z0-9]{8}$/);
    expect(resolveFileId(f)).toBe(first);
    expect(f._store[SYNTHETIC_ID_PLUGINDATA]).toBe(first);
  });
  it("still returns a synthetic id when setPluginData throws (read-only file)", () => {
    const f = mockFigma(undefined);
    f.root.setPluginData = () => {
      throw new Error("read-only file");
    };
    expect(() => resolveFileId(f)).not.toThrow();
    expect(resolveFileId(f)).toMatch(/^syn_[a-z0-9]{8}$/);
  });
});

describe("restampFileId (duplicate id)", () => {
  it("writes a fresh syn_ id that differs from the old one and persists it", () => {
    const f = mockFigma(undefined);
    const old = resolveFileId(f);
    const { oldId, newId } = restampFileId(f);
    expect(oldId).toBe(old);
    expect(newId).toMatch(/^syn_[a-z0-9]{8}$/);
    expect(newId).not.toBe(oldId);
    expect(resolveFileId(f)).toBe(newId);
    expect(f._store[SYNTHETIC_ID_PLUGINDATA]).toBe(newId);
  });

  it("records when and under which file name the id was stamped", () => {
    const f = mockFigma(undefined);
    resolveFileId(f);
    const before = Date.now();
    restampFileId(f);
    expect(Number(f._store[STAMPED_AT_PLUGINDATA])).toBeGreaterThanOrEqual(before);
    expect(f._store[STAMPED_NAME_PLUGINDATA]).toBe("Design file");
  });

  it("drops a verified key copied from the original file", () => {
    const f = mockFigma(undefined);
    f.root.setPluginData(VERIFIED_KEY_PLUGINDATA, "verifiedABC");
    const { oldId, newId } = restampFileId(f);
    expect(oldId).toBe("verifiedABC");
    expect(newId).toMatch(/^syn_/);
    expect(resolveFileId(f)).toBe(newId);
  });

  it("stamps time and name on the first synthetic stamp too", () => {
    const f = mockFigma(undefined);
    resolveFileId(f);
    expect(f._store[STAMPED_AT_PLUGINDATA]).toMatch(/^\d+$/);
    expect(f._store[STAMPED_NAME_PLUGINDATA]).toBe("Design file");
  });
});

describe("read-only files keep one id per plugin run", () => {
  function readOnly(f: any) {
    f.root.setPluginData = () => {
      throw new Error("read-only file");
    };
    return f;
  }

  it("returns the same synthetic id on every call when it cannot be persisted", () => {
    const f = readOnly(mockFigma(undefined));
    const first = resolveFileId(f);
    expect(first).toMatch(/^syn_[a-z0-9]{8}$/);
    expect(resolveFileId(f)).toBe(first);
    expect(resolveFileId(f)).toBe(first);
  });

  it("restamp on a read-only file reports the cached id as old and keeps the new one", () => {
    const f = mockFigma(undefined);
    f.root.setPluginData(SYNTHETIC_ID_PLUGINDATA, "syn_copied1");
    readOnly(f);
    const { oldId, newId } = restampFileId(f);
    expect(oldId).toBe("syn_copied1");
    expect(newId).not.toBe(oldId);
    expect(resolveFileId(f)).toBe(newId);
    expect(resolveFileId(f)).toBe(newId);
  });

  it("restamp leaves a real fileKey alone", () => {
    const f = mockFigma("realkey123");
    expect(restampFileId(f)).toEqual({ oldId: "realkey123", newId: "realkey123" });
  });
});
