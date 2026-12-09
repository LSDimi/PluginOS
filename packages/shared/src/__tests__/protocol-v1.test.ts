import { describe, it, expect } from "vitest";
import {
  PLUGINOS_PROTOCOL,
  PLUGINOS_PRODUCT,
  parseMessage,
  isDiscoveryInfo,
  type ServerHello,
  type StatusMessage,
  type RestampMessage,
  type RestampedMessage,
  type PingMessage,
  type PongMessage,
  type ErrorMessage,
  type ServerToPluginMessage,
} from "../index.js";

const roundTrip = (m: unknown) => parseMessage(JSON.stringify(m));

describe("protocol v1 constants", () => {
  it("exposes protocol and product", () => {
    expect(PLUGINOS_PROTOCOL).toBe(1);
    expect(PLUGINOS_PRODUCT).toBe("pluginos");
  });
});

describe("parseMessage v1", () => {
  it("round-trips ErrorMessage as a server-to-plugin message", () => {
    const m: ErrorMessage = { type: "error", message: "status needs a non-empty fileId" };
    const asServer: ServerToPluginMessage = m;
    expect(roundTrip(asServer)).toEqual(m);
  });
  it("round-trips ServerHello", () => {
    const m: ServerHello = { type: "SERVER_HELLO", protocol: 1, packageVersion: "1.0.0" };
    expect(roundTrip(m)).toEqual(m);
  });
  it("round-trips StatusMessage", () => {
    const m: StatusMessage = {
      type: "status",
      fileId: "f1",
      fileName: "A",
      currentPage: "P",
      editorType: "figma",
      visibility: "visible",
      lastUserActivityAt: 1,
      rest_configured: true,
    };
    expect(roundTrip(m)).toEqual(m);
  });
  it("round-trips RestampMessage and RestampedMessage", () => {
    const a: RestampMessage = { type: "restamp", reason: "duplicate_id" };
    const b: RestampedMessage = { type: "restamped", oldId: "a", newId: "b" };
    expect(roundTrip(a)).toEqual(a);
    expect(roundTrip(b)).toEqual(b);
  });
  it("round-trips ping and pong", () => {
    const a: PingMessage = { type: "ping", t: 5 };
    const b: PongMessage = { type: "pong", t: 5 };
    expect(roundTrip(a)).toEqual(a);
    expect(roundTrip(b)).toEqual(b);
  });
  it("rejects status with empty fileId", () => {
    expect(
      roundTrip({
        type: "status",
        fileId: "",
        fileName: "A",
        currentPage: "P",
        editorType: "figma",
        visibility: "visible",
        lastUserActivityAt: 1,
      })
    ).toBeNull();
  });
});

describe("isDiscoveryInfo", () => {
  const ok = {
    product: "pluginos",
    protocol: 1,
    role: "daemon",
    packageVersion: "1.0.0",
    startedAt: 1,
    pluginPort: 9500,
    controlPort: 9499,
  };
  it("accepts a valid body", () => {
    expect(isDiscoveryInfo(ok)).toBe(true);
    expect(isDiscoveryInfo({ ...ok, role: "handover", pluginPort: null })).toBe(true);
  });
  it("rejects wrong product or missing protocol", () => {
    expect(isDiscoveryInfo({ ...ok, product: "other" })).toBe(false);
    const { protocol: _p, ...rest } = ok;
    expect(isDiscoveryInfo(rest)).toBe(false);
  });
  it("rejects a 0.8 state.json body", () => {
    expect(isDiscoveryInfo({ version: 1, pid: 1, port: 9500, serverVersion: "0.8.1" })).toBe(false);
  });
  it("rejects non-objects", () => {
    expect(isDiscoveryInfo(null)).toBe(false);
    expect(isDiscoveryInfo("x")).toBe(false);
  });
});
