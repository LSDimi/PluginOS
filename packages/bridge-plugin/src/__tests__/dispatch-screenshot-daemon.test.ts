import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma } from "./helpers/mock-figma";
import { dispatchRunOperation } from "../dispatch";
import "../operations"; // self-register all ops

// A beta.3 daemon has no image content or result cap: the plugin must not
// hand it a base64 PNG. Only the new daemon sets `progress: true` (R10).

beforeEach(() => {
  installMockFigma();
});

const env = { isHidden: () => false };
const session = { id: "s1", label: "Claude" };
const msg = (extra: Record<string, unknown>) => ({
  id: "r1",
  type: "run_operation",
  operation: "screenshot",
  params: {},
  session,
  ...extra,
});

describe("dispatch: screenshot and the daemon's age", () => {
  it("no progress flag (beta.3 daemon) -> daemon_too_old", async () => {
    const out = (await dispatchRunOperation(msg({}), env)) as any;
    expect(out.success).toBe(true);
    expect(out.result.error).toBe("daemon_too_old");
    expect(out.result._hint).toBe("Update PluginOS: run npx pluginos doctor.");
  });

  it("progress: true (new daemon) -> the op runs", async () => {
    const out = (await dispatchRunOperation(msg({ progress: true }), env)) as any;
    expect(out.result.error).not.toBe("daemon_too_old");
  });
});
