import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
  type Progress,
} from "@modelcontextprotocol/sdk/types.js";
import { PLUGINOS_PROTOCOL } from "@pluginos/shared";
import type { RoleDecision } from "../role.js";
import { SERVER_INSTRUCTIONS } from "../instructions.js";

export const LINK_WAIT_MS = 10_000;
/** Must exceed wait_for_reconnect's 300s ceiling — the daemon owns real timeouts. */
export const FORWARD_TIMEOUT_MS = 600_000;

const UNAVAILABLE_TEXT =
  "PluginOS daemon restarting — retry this call, or call wait_for_reconnect.";

/** The link died after the call was sent: it may have run (a write may have landed). */
const MID_CALL_TEXT =
  "PluginOS daemon restarting — the call may have run; check the file before retrying " +
  "(call wait_for_reconnect first).";

/**
 * Remediation text for a shim blocked by its role decision, or null when
 * the decision does not block. Points at `npx pluginos doctor`; never
 * suggests stopping another process.
 */
export function blockedMessage(reason: RoleDecision | null): string | null {
  if (reason?.mode === "foreign") {
    return `PluginOS control port ${reason.port} is held by a non-PluginOS process; run \`npx pluginos doctor\`.`;
  }
  if (reason?.mode === "incompatible") {
    const { info } = reason;
    return (
      `PluginOS control port ${info.controlPort} is held by PluginOS ${info.packageVersion} ` +
      `(protocol ${info.protocol}); this session speaks protocol ${PLUGINOS_PROTOCOL}. ` +
      "Run `npx pluginos doctor`."
    );
  }
  return null;
}
/**
 * The session layer: a stdio-facing MCP server that terminates the MCP
 * session locally (so the client never re-initializes) and forwards tool
 * traffic to whatever daemon link is current. Tool definitions are always
 * the DAEMON's — a version-skewed shim serves its daemon's surface.
 */
export function createShimServer(
  waitForLink: () => Promise<Client | null>,
  shimVersion: string,
  getBlockedReason: () => RoleDecision | null = () => null
): Server {
  const unavailableText = (): string => blockedMessage(getBlockedReason()) ?? UNAVAILABLE_TEXT;

  const server = new Server(
    { name: "pluginos", version: shimVersion },
    { capabilities: { tools: { listChanged: true } }, instructions: SERVER_INSTRUCTIONS }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const link = await waitForLink();
    if (!link) {
      throw new McpError(ErrorCode.InternalError, unavailableText());
    }
    return await link.listTools();
  });

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const link = await waitForLink();
    if (!link) {
      return { content: [{ type: "text" as const, text: unavailableText() }], isError: true };
    }
    // Progress goes back to the agent under the agent's own token, and only
    // when it sent one. The daemon asks the plugin for progress either way.
    const progressToken = req.params._meta?.progressToken;
    const onprogress =
      progressToken === undefined
        ? undefined
        : (p: Progress): void => {
            extra
              .sendNotification({
                method: "notifications/progress",
                params: { ...p, progressToken },
              })
              .catch(() => {
                // best-effort: a lost progress never fails the call
              });
          };
    try {
      return await link.callTool(
        { name: req.params.name, arguments: req.params.arguments },
        undefined,
        {
          timeout: FORWARD_TIMEOUT_MS,
          // The agent's cancel reaches the daemon (and from there the plugin).
          signal: extra.signal,
          resetTimeoutOnProgress: true,
          onprogress,
        }
      );
    } catch (err) {
      // The link died mid-call (daemon restart, forward timeout). Absorb it:
      // tools/call must ALWAYS resolve to an isError RESULT, never surface a
      // protocol error to the stdio client.
      return {
        content: [
          {
            type: "text" as const,
            text: `${MID_CALL_TEXT} (link error: ${(err as Error).message})`,
          },
        ],
        isError: true,
      };
    }
  });

  return server;
}
