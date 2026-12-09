// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { answerPing, serverErrorText, startVisibilityReporting } from "../ui/presence";

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("visibility reporting", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
    setVisibility("visible");
  });

  it("posts a visibility message with 'hidden' when the tab goes to the background", () => {
    const target = { postMessage: vi.fn() };
    stop = startVisibilityReporting(target, document);
    target.postMessage.mockClear();
    setVisibility("hidden");
    expect(target.postMessage).toHaveBeenCalledWith(
      { pluginMessage: { type: "visibility", visibility: "hidden" } },
      "*"
    );
  });

  it("reports the current state on start and stops after the returned cleanup", () => {
    const target = { postMessage: vi.fn() };
    stop = startVisibilityReporting(target, document);
    expect(target.postMessage).toHaveBeenCalledWith(
      { pluginMessage: { type: "visibility", visibility: "visible" } },
      "*"
    );
    stop();
    stop = null;
    target.postMessage.mockClear();
    setVisibility("hidden");
    expect(target.postMessage).not.toHaveBeenCalled();
  });
});

describe("heartbeat", () => {
  it("answers a ping frame with a pong carrying the same t", () => {
    const socket = { send: vi.fn() };
    expect(answerPing({ type: "ping", t: 12345 }, socket)).toBe(true);
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: "pong", t: 12345 });
  });

  it("ignores other frames", () => {
    const socket = { send: vi.fn() };
    expect(answerPing({ type: "run_operation", id: "x" }, socket)).toBe(false);
    expect(socket.send).not.toHaveBeenCalled();
  });

  it("does not throw if the socket closed mid-send", () => {
    const socket = {
      send: vi.fn(() => {
        throw new Error("closed");
      }),
    };
    expect(() => answerPing({ type: "ping", t: 1 }, socket)).not.toThrow();
  });
});

describe("server error frames", () => {
  it("extracts the text of an error frame for the UI", () => {
    expect(serverErrorText({ type: "error", message: "the same file is open twice" })).toBe(
      "the same file is open twice"
    );
  });

  it("falls back to a generic text and ignores other frames", () => {
    expect(serverErrorText({ type: "error" })).toBe("Unknown server error");
    expect(serverErrorText({ type: "ping", t: 1 })).toBeNull();
  });
});
