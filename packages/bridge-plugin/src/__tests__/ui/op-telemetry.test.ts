// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { ActivityLog } from "../../ui/activity-log.js";
import { createOpTelemetryHandler } from "../../ui/op-telemetry.js";

describe("createOpTelemetryHandler", () => {
  let host: HTMLElement;
  let log: ActivityLog;
  let running: Array<[boolean, string | undefined]>;
  let handle: ReturnType<typeof createOpTelemetryHandler>;

  beforeEach(() => {
    document.body.innerHTML = `<div id="activity-log"></div>`;
    host = document.getElementById("activity-log")!;
    log = new ActivityLog(host);
    running = [];
    handle = createOpTelemetryHandler({
      showRunning: (r, op) => running.push([r, op]),
      recordHistory: (e) => {
        log.push(e);
        log.render();
      },
    });
  });

  it("one OP_START + OP_END pair renders exactly one row", () => {
    expect(handle({ type: "OP_START", op: "audit_motion", label: "C", params: {} })).toBe(true);
    expect(host.querySelectorAll(".activity-row").length).toBe(0);
    expect(handle({ type: "OP_END", op: "audit_motion", status: "ok", durationMs: 12 })).toBe(true);
    expect(host.querySelectorAll(".activity-row").length).toBe(1);
    expect(host.textContent).toContain("audit_motion");
    expect(running).toEqual([
      [true, "audit_motion"],
      [false, undefined],
    ]);
  });

  it("the first OP_END does not clear the running card while another op runs", () => {
    handle({ type: "OP_START", op: "a", label: "C", params: {} });
    handle({ type: "OP_START", op: "b", label: "C", params: {} });
    handle({ type: "OP_END", op: "b", status: "ok", durationMs: 1 });
    expect(running.at(-1)).toEqual([true, "a"]);
    handle({ type: "OP_END", op: "a", status: "ok", durationMs: 1 });
    expect(running.at(-1)).toEqual([false, undefined]);
    expect(host.querySelectorAll(".activity-row").length).toBe(2);
  });

  it("reset forgets ops whose END never came (socket dropped)", () => {
    handle({ type: "OP_START", op: "a", label: "C", params: {} });
    handle.reset();
    handle({ type: "OP_START", op: "b", label: "C", params: {} });
    handle({ type: "OP_END", op: "b", status: "ok", durationMs: 1 });
    expect(running.at(-1)).toEqual([false, undefined]);
  });

  it("an error END renders an err row", () => {
    handle({ type: "OP_END", op: "x", status: "error", durationMs: 1, error: "boom" });
    expect(host.querySelector(".activity-op.err")).not.toBeNull();
  });

  it("ignores other messages", () => {
    expect(handle({ type: "SESSIONS" })).toBe(false);
  });
});
