// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { ActivityLog } from "../../ui/activity-log.js";
import { handleOpTelemetry } from "../../ui/op-telemetry.js";

describe("handleOpTelemetry", () => {
  let host: HTMLElement;
  let log: ActivityLog;
  let running: Array<[boolean, string | undefined]>;
  const handlers = () => ({
    showRunning: (r: boolean, op?: string) => running.push([r, op]),
    recordHistory: (e: Parameters<ActivityLog["push"]>[0]) => {
      log.push(e);
      log.render();
    },
  });

  beforeEach(() => {
    document.body.innerHTML = `<div id="activity-log"></div>`;
    host = document.getElementById("activity-log")!;
    log = new ActivityLog(host);
    running = [];
  });

  it("one OP_START + OP_END pair renders exactly one row", () => {
    const h = handlers();
    expect(
      handleOpTelemetry({ type: "OP_START", op: "audit_motion", label: "C", params: {} }, h)
    ).toBe(true);
    expect(host.querySelectorAll(".activity-row").length).toBe(0);
    expect(
      handleOpTelemetry({ type: "OP_END", op: "audit_motion", status: "ok", durationMs: 12 }, h)
    ).toBe(true);
    expect(host.querySelectorAll(".activity-row").length).toBe(1);
    expect(host.textContent).toContain("audit_motion");
    expect(running).toEqual([
      [true, "audit_motion"],
      [false, undefined],
    ]);
  });

  it("an error END renders an err row", () => {
    handleOpTelemetry(
      { type: "OP_END", op: "x", status: "error", durationMs: 1, error: "boom" },
      handlers()
    );
    expect(host.querySelector(".activity-op.err")).not.toBeNull();
  });

  it("ignores other messages", () => {
    expect(handleOpTelemetry({ type: "SESSIONS" }, handlers())).toBe(false);
  });
});
