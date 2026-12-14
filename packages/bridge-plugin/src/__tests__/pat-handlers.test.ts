import { describe, it, expect, beforeEach } from "vitest";
import { getPat, setPat, clearPat, getPatSavedAt, PAT_STORAGE_KEY } from "../utils/pat";
import { patSavedText } from "../ui/pat-status";

function mockFigma() {
  const store: Record<string, unknown> = {};
  return {
    clientStorage: {
      getAsync: async (k: string) => store[k],
      setAsync: async (k: string, v: unknown) => {
        store[k] = v;
      },
      deleteAsync: async (k: string) => {
        delete store[k];
      },
    },
    _store: store,
  } as any;
}

describe("PAT storage", () => {
  let f: any;
  beforeEach(() => {
    f = mockFigma();
  });

  it("round-trips set → get → clear", async () => {
    expect(await getPat(f)).toBeNull();
    await setPat(f, "figd_secret");
    expect(await getPat(f)).toBe("figd_secret");
    expect(f._store[PAT_STORAGE_KEY]).toBe("figd_secret");
    await clearPat(f);
    expect(await getPat(f)).toBeNull();
  });

  it("treats empty/whitespace tokens as not configured", async () => {
    await setPat(f, "   ");
    expect(await getPat(f)).toBeNull();
  });

  it("remembers when the token was saved (Figma tokens expire), and forgets on clear", async () => {
    expect(await getPatSavedAt(f)).toBeNull();
    await setPat(f, "figd_secret");
    const saved = await getPatSavedAt(f);
    expect(saved).not.toBeNull();
    expect(Number.isNaN(new Date(saved!).getTime())).toBe(false);
    await clearPat(f);
    expect(await getPatSavedAt(f)).toBeNull();
  });
});

describe("Comments access status text", () => {
  it("shows the saved date when known", () => {
    expect(patSavedText("2026-12-15T08:00:00.000Z")).toBe("Set up ✓ (saved 15 Dec 2026)");
  });
  it("falls back when the date is unknown (token saved by an older build)", () => {
    expect(patSavedText(undefined)).toBe("Set up ✓");
    expect(patSavedText("nonsense")).toBe("Set up ✓");
  });
});
