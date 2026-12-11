import { describe, it, expect } from "vitest";
import {
  AGENT_PROTOCOL_VERSION,
  AGENT_PATH,
  createAgentHello,
  createDaemonHello,
  createMcpFrame,
  createSessionLabelUpdate,
  createSessionTargetUpdate,
  parseAgentMessage,
} from "../protocol.js";

describe("agent protocol", () => {
  it("exposes protocol constants", () => {
    expect(AGENT_PROTOCOL_VERSION).toBe(2);
    expect(AGENT_PATH).toBe("/agent");
  });

  it("creates an AGENT_HELLO with the current protocol version", () => {
    expect(createAgentHello("0.6.0")).toEqual({
      type: "AGENT_HELLO",
      agentProtocol: 2,
      protocol: 1,
      packageVersion: "0.6.0",
      shimVersion: "0.6.0",
    });
    expect(createAgentHello("0.6.0", "session-a").sessionLabel).toBe("session-a");
  });

  it("creates a DAEMON_HELLO", () => {
    expect(createDaemonHello("0.6.0")).toEqual({
      type: "DAEMON_HELLO",
      agentProtocol: 2,
      protocol: 1,
      packageVersion: "0.6.0",
      serverVersion: "0.6.0",
    });
  });

  it("parses handover messages and rejects malformed state", () => {
    expect(parseAgentMessage('{"type":"HANDOVER_OFFER"}')).toEqual({ type: "HANDOVER_OFFER" });
    expect(parseAgentMessage('{"type":"HANDOVER_DONE"}')).toEqual({ type: "HANDOVER_DONE" });
    const state = {
      type: "HANDOVER_STATE",
      sessions: [{ sessionId: "s1", label: "a", targetFileId: null }],
    };
    expect(parseAgentMessage(JSON.stringify(state))).toEqual(state);
    expect(parseAgentMessage('{"type":"HANDOVER_STATE","sessions":[{"sessionId":1}]}')).toBeNull();
    expect(parseAgentMessage('{"type":"HANDOVER_STATE"}')).toBeNull();
  });

  it("carries plans on HANDOVER_STATE; a malformed plan list drops the plans, not the state", () => {
    const sessions = [{ sessionId: "s1", label: "a", targetFileId: null }];
    const plans = [{ id: "plan_0000abcd", sessionId: "s1", fileId: "f", op: "x", createdAt: 1 }];
    expect(parseAgentMessage(JSON.stringify({ type: "HANDOVER_STATE", sessions, plans }))).toEqual({
      type: "HANDOVER_STATE",
      sessions,
      plans,
    });
    expect(
      parseAgentMessage(JSON.stringify({ type: "HANDOVER_STATE", sessions, plans: "nope" }))
    ).toEqual({ type: "HANDOVER_STATE", sessions });
  });

  it("wraps a JSON-RPC payload in an mcp frame", () => {
    const payload = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect(createMcpFrame(payload)).toEqual({ type: "mcp", payload });
  });

  it("round-trips messages through parseAgentMessage", () => {
    const hello = createAgentHello("0.6.0");
    expect(parseAgentMessage(JSON.stringify(hello))).toEqual(hello);
    const frame = createMcpFrame({ jsonrpc: "2.0", id: 2, method: "ping" });
    expect(parseAgentMessage(JSON.stringify(frame))).toEqual(frame);
  });

  it("returns null for garbage, non-objects, and unknown types", () => {
    expect(parseAgentMessage("not json")).toBeNull();
    expect(parseAgentMessage('"a string"')).toBeNull();
    expect(parseAgentMessage('{"type":"SOMETHING_ELSE"}')).toBeNull();
    expect(parseAgentMessage('{"type":"mcp"}')).toBeNull(); // mcp frame requires payload
  });

  it("returns null for hello messages with missing or wrong-typed fields", () => {
    expect(parseAgentMessage('{"type":"AGENT_HELLO"}')).toBeNull();
    expect(
      parseAgentMessage('{"type":"AGENT_HELLO","agentProtocol":1,"shimVersion":42}')
    ).toBeNull();
    expect(
      parseAgentMessage(
        '{"type":"AGENT_HELLO","agentProtocol":1,"shimVersion":"0.6.0","sessionLabel":7}'
      )
    ).toBeNull();
    expect(parseAgentMessage('{"type":"DAEMON_HELLO"}')).toBeNull();
    // v2: protocol and packageVersion are required on both hellos.
    expect(
      parseAgentMessage('{"type":"AGENT_HELLO","agentProtocol":2,"shimVersion":"1.0.0"}')
    ).toBeNull();
    expect(
      parseAgentMessage('{"type":"DAEMON_HELLO","agentProtocol":2,"serverVersion":"1.0.0"}')
    ).toBeNull();
    expect(
      parseAgentMessage('{"type":"DAEMON_HELLO","agentProtocol":"1","serverVersion":"0.7.0"}')
    ).toBeNull();
  });

  it("round-trips a valid DAEMON_HELLO", () => {
    const hello = createDaemonHello("0.7.0");
    expect(parseAgentMessage(JSON.stringify(hello))).toEqual(hello);
  });

  it("round-trips SESSION_LABEL and rejects malformed ones", () => {
    const update = createSessionLabelUpdate("Claude (Steve)", true);
    expect(parseAgentMessage(JSON.stringify(update))).toEqual(update);
    expect(parseAgentMessage('{"type":"SESSION_LABEL","label":"x"}')).toBeNull();
    expect(
      parseAgentMessage('{"type":"SESSION_LABEL","label":3,"clientSupportsElicitation":false}')
    ).toBeNull();
  });

  it("carries an optional sessionId on AGENT_HELLO, bounded in length", () => {
    const hello = createAgentHello("1.0.0", "Claude", "shim-abc");
    expect(parseAgentMessage(JSON.stringify(hello))).toEqual(hello);
    const long = { ...createAgentHello("1.0.0"), sessionId: "x".repeat(500) };
    expect(parseAgentMessage(JSON.stringify(long))).toBeNull();
    expect(
      parseAgentMessage(JSON.stringify({ ...createAgentHello("1.0.0"), sessionId: "" }))
    ).toBeNull();
  });

  it("round-trips SESSION_TARGET and a shim-held targetFileId", () => {
    expect(parseAgentMessage(JSON.stringify(createSessionTargetUpdate("id-a")))).toEqual({
      type: "SESSION_TARGET",
      fileId: "id-a",
    });
    expect(parseAgentMessage(JSON.stringify(createSessionTargetUpdate(null)))).toEqual({
      type: "SESSION_TARGET",
      fileId: null,
    });
    expect(parseAgentMessage('{"type":"SESSION_TARGET","fileId":7}')).toBeNull();
    const hello = createAgentHello("1.0.0", undefined, "s", "id-a");
    expect(parseAgentMessage(JSON.stringify(hello))).toEqual(hello);
    const label = { ...createSessionLabelUpdate("L", false), targetFileId: null };
    expect(parseAgentMessage(JSON.stringify(label))).toEqual(label);
    expect(parseAgentMessage(JSON.stringify({ ...hello, targetFileId: 3 }))).toBeNull();
  });

  it("carries the target's name on SESSION_TARGET, AGENT_HELLO, SESSION_LABEL and HANDOVER_STATE", () => {
    const t = createSessionTargetUpdate("f1", "Claude's file");
    expect(parseAgentMessage(JSON.stringify(t))).toEqual(t);
    expect(createSessionTargetUpdate(null, "x")).toEqual({ type: "SESSION_TARGET", fileId: null });
    expect(parseAgentMessage('{"type":"SESSION_TARGET","fileId":"f1","fileName":7}')).toBeNull();

    const hello = createAgentHello("1.0.0", undefined, "sid", "f1", "Claude's file");
    expect(parseAgentMessage(JSON.stringify(hello))).toEqual(hello);
    expect(parseAgentMessage(JSON.stringify({ ...hello, targetFileName: 1 }))).toBeNull();

    const label = {
      ...createSessionLabelUpdate("L", false),
      targetFileId: "f1",
      targetFileName: "Claude's file",
    };
    expect(parseAgentMessage(JSON.stringify(label))).toEqual(label);

    const state = {
      type: "HANDOVER_STATE",
      sessions: [{ sessionId: "s", label: "L", targetFileId: "f1", targetFileName: "N" }],
    };
    expect(parseAgentMessage(JSON.stringify(state))).toEqual(state);
  });
});
