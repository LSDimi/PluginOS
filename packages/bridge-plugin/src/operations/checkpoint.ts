import { registerOperation } from "./registry";
import { ALL_EDITORS, hasApi, unsupported } from "./support";
import type { OperationContext } from "./context";
import { ensureCheckpoint } from "../journal/checkpoint";

// Manual checkpoint: saves a named version now, even if the session already has one.
registerOperation({
  manifest: {
    name: "checkpoint",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: [] as const,
    journaled: false as const,
    nodeScope: false as const,
    description:
      "Save a named version in the file's version history now, so the user can restore this point.",
    category: "collab" as const,
    params: {},
    returns:
      "{ checkpoint: string } | { checkpoint: null, error, _hint } | { error: 'unsupported', reason, _hint }",
  },
  async execute(ctx: OperationContext) {
    // The same global figma ensureCheckpoint saves through.
    if (!hasApi((globalThis as any).figma, "saveVersionHistoryAsync")) {
      return unsupported("figma.saveVersionHistoryAsync is not available in this editor");
    }
    // Deliberately ignores PLUGINOS_CHECKPOINTS=off: the user asked for this one explicitly.
    const title = await ensureCheckpoint(ctx.session, "checkpoint", { enabled: true, force: true });
    if (!title) {
      return {
        checkpoint: null,
        error: "Could not save a version (the file may be view-only).",
        _hint: "No checkpoint was taken.",
      };
    }
    return { checkpoint: title };
  },
});
