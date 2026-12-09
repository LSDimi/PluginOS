import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { PLUGINOS_PROTOCOL, type DiscoveryInfo } from "@pluginos/shared";
import { fetchDiscovery, rankDaemons, discoverDaemons } from "../discovery.js";

function info(overrides: Partial<DiscoveryInfo> = {}): DiscoveryInfo {
  return {
    product: "pluginos",
    protocol: PLUGINOS_PROTOCOL,
    role: "daemon",
    packageVersion: "1.0.0",
    startedAt: 100,
    pluginPort: 9502,
    controlPort: 9499,
    ...overrides,
  };
}

// A 0.8 server: answers /state.json, 404s /pluginos.
const LEGACY_STATE = {
  version: 1,
  pid: 1,
  port: 9500,
  serverVersion: "0.8.1",
  startedAt: 999,
  parentPid: 99,
  parentAlive: true,
  socketPath: null,
};

type FetchMock = ReturnType<typeof vi.fn>;

describe("fetchDiscovery", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("GETs /pluginos and returns a valid v1 DiscoveryInfo", async () => {
    const body = info();
    const fetchMock = fetch as unknown as FetchMock;
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => body });
    expect(await fetchDiscovery(9502)).toEqual(body);
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:9502/pluginos");
  });

  it("returns null on a non-200 response", async () => {
    (fetch as unknown as FetchMock).mockResolvedValueOnce({ ok: false });
    expect(await fetchDiscovery(9500)).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    (fetch as unknown as FetchMock).mockRejectedValueOnce(new Error("boom"));
    expect(await fetchDiscovery(9500)).toBeNull();
  });

  it("returns null for a body that is not DiscoveryInfo", async () => {
    (fetch as unknown as FetchMock).mockResolvedValueOnce({
      ok: true,
      json: async () => LEGACY_STATE,
    });
    expect(await fetchDiscovery(9500)).toBeNull();
  });

  it("returns null for a different protocol", async () => {
    (fetch as unknown as FetchMock).mockResolvedValueOnce({
      ok: true,
      json: async () => info({ protocol: PLUGINOS_PROTOCOL + 1 }),
    });
    expect(await fetchDiscovery(9500)).toBeNull();
  });
});

describe("rankDaemons", () => {
  it("puts role:daemon before a newer handover entry", () => {
    const ranked = rankDaemons([
      { port: 9501, info: info({ role: "handover", startedAt: 500 }) },
      { port: 9502, info: info({ role: "daemon", startedAt: 100 }) },
    ]);
    expect(ranked.map((c) => c.port)).toEqual([9502, 9501]);
  });

  it("sorts same-role entries newest startedAt first", () => {
    const ranked = rankDaemons([
      { port: 9500, info: info({ startedAt: 100 }) },
      { port: 9501, info: info({ startedAt: 300 }) },
      { port: 9502, info: info({ startedAt: 200 }) },
    ]);
    expect(ranked.map((c) => c.port)).toEqual([9501, 9502, 9500]);
  });
});

describe("discoverDaemons (probe-and-rank end-to-end)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores pre-1.0 servers", async () => {
    const fetchMock = fetch as unknown as FetchMock;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes(":9500/state.json")) return { ok: true, json: async () => LEGACY_STATE };
      if (url.includes(":9500/pluginos")) return { ok: false, status: 404 };
      if (url.includes(":9502/pluginos")) return { ok: true, json: async () => info() };
      throw new Error("ECONNREFUSED");
    });
    const ranked = await discoverDaemons([9500, 9501, 9502]);
    expect(ranked.map((c) => c.port)).toEqual([9502]);
  });

  it("returns empty when no servers respond", async () => {
    (fetch as unknown as FetchMock).mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await discoverDaemons([9500, 9501])).toEqual([]);
  });
});
