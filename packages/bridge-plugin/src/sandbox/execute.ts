// execute_figma: runs the agent's code against the sandbox proxy and, unless
// the call is readOnly, journals it best-effort (Plan 2, Task 5):
//   - journaled props set through the proxy record before/after values;
//   - created/removed ids come from the proxy (create*/remove()) and from
//     NodeChangeEvent CREATE/DELETE on the current page and on every page the
//     code loads (page.loadAsync()), deduped by id; REMOTE changes are ignored;
//   - any other write is listed in `notJournaled` ("<prop> on <id>",
//     "<method>() on <id>"), at most 20 items, then "… and N more".
// Commit, save and stamp follow runWithJournal (partial entry on throw, the
// error names the entry, a failed save becomes `journal_error`).
import type { SessionContext } from "@pluginos/shared";
import { NO_SESSION } from "../operations/context";
import { safeSerialize } from "../utils/serializer";
import { beginEntry, isSceneNode, runWithJournal, type JournalWriter } from "../journal/journal";
import { createJournalStore, type JournalStore } from "../journal/store";
import { createSandbox, type Recorder } from "./figma-proxy";

export const NOT_JOURNALED_MAX = 20;

export interface ExecuteRequest {
  /** The compiled agent code: called with the sandboxed `figma`. */
  run: (figma: PluginAPI) => Promise<unknown>;
  timeout: number;
  readOnly?: boolean;
  session?: SessionContext;
}

export interface ExecuteDeps {
  store?: JournalStore;
  /** Checkpoint name taken before this write (Task 6); null when none. */
  checkpoint?: string | null;
}

export function notJournaledHint(checkpoint: string | null): string {
  return checkpoint
    ? `Some changes are not journaled — restore checkpoint ${checkpoint} to undo them.`
    : "Some changes are not journaled — no checkpoint was taken, so revert cannot undo them.";
}

function safeRead(node: any, prop: string): unknown {
  try {
    return node[prop];
  } catch {
    return undefined;
  }
}

interface ExecuteRecorder extends Recorder {
  /** Listen to a page's nodechange (once per page). */
  listen(page: any): void;
  /** Stop taking events and flush the "… and N more" marker. Call before commit. */
  finish(): void;
  /** Remove every listener (after commit). */
  close(): void;
  hasNotJournaled(): boolean;
}

function createExecuteRecorder(writer: JournalWriter): ExecuteRecorder {
  const info = new Map<string, { name?: string; type?: string }>();
  const notes = new Set<string>();
  let overflow = 0;
  let closed = false;
  const pages = new Map<any, (event: any) => void>();

  function remember(node: any): void {
    if (!node || typeof node.id !== "string" || info.has(node.id)) return;
    const name = safeRead(node, "name");
    const type = safeRead(node, "type");
    info.set(node.id, {
      name: typeof name === "string" ? name : undefined,
      type: typeof type === "string" ? type : undefined,
    });
  }

  function note(what: string): void {
    if (notes.has(what)) return;
    notes.add(what);
    if (notes.size <= NOT_JOURNALED_MAX) writer.notJournaled(what);
    else overflow++;
  }

  /** A removed scene node: only `id` is safe to read; fall back to what was seen earlier. */
  function removedStub(node: any): BaseNode {
    const known = info.get(node.id);
    const name = safeRead(node, "name");
    const type = safeRead(node, "type");
    return {
      id: node.id,
      name: typeof name === "string" ? name : (known?.name ?? ""),
      type: typeof type === "string" ? type : (known?.type ?? "UNKNOWN"),
      parent: null,
    } as unknown as BaseNode;
  }

  function onNodeChange(event: any): void {
    if (closed || !event || !Array.isArray(event.nodeChanges)) return;
    for (const change of event.nodeChanges) {
      if (!change || typeof change.id !== "string" || change.origin === "REMOTE") continue;
      if (change.type === "CREATE") {
        remember(change.node);
        writer.created(change.id);
      } else if (change.type === "DELETE") {
        writer.removed(removedStub(change.node ?? { id: change.id }));
      }
    }
  }

  function listen(page: any): void {
    if (closed || !page || pages.has(page)) return;
    try {
      page.on("nodechange", onNodeChange);
      pages.set(page, onNodeChange);
    } catch {
      // best effort: no events from this page
    }
  }

  return {
    before(node, prop) {
      remember(node);
      // Ruling 9: pages, styles etc. are not journaled; say so.
      if (isSceneNode(node)) writer.before(node, prop);
      else note(`${prop} on ${node.id}`);
    },
    created(id, node) {
      if (node && !isSceneNode(node)) {
        note(safeRead(node, "type") === "PAGE" ? "page creation" : `created ${id}`);
        return;
      }
      remember(node);
      writer.created(id);
    },
    removed(n) {
      const node = n as any;
      if (!node || typeof node.id !== "string") return;
      if (!("parent" in node)) {
        note(`removed ${node.id}`);
        return;
      }
      const type = safeRead(node, "type");
      if (type === "DOCUMENT") return;
      if (type === "PAGE") {
        note("page removal");
        return;
      }
      writer.removed(removedStub(node));
    },
    untracked(node, what) {
      note(`${what} on ${node.id}`);
    },
    pageLoaded: listen,
    listen,
    finish() {
      // Events after this point belong to no entry (the commit follows).
      closed = true;
      if (overflow > 0) writer.notJournaled(`… and ${overflow} more`);
      overflow = 0;
    },
    close() {
      closed = true;
      for (const [page, fn] of pages) {
        try {
          page.off("nodechange", fn);
        } catch {
          // page gone
        }
      }
      pages.clear();
    },
    hasNotJournaled() {
      return notes.size > 0;
    },
  };
}

function withTimeout<T>(p: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Execution timed out after ${timeout}ms`)), timeout);
  });
  return Promise.race([p, t]).then(
    (v) => {
      clearTimeout(timer);
      return v;
    },
    (err) => {
      clearTimeout(timer);
      throw err;
    }
  );
}

/** Attach journal fields: merged into a plain-object result, else `{ result, ... }`. */
function withMeta(value: unknown, meta: Record<string, unknown>): unknown {
  if (Object.keys(meta).length === 0) return value;
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as object), ...meta };
  }
  return { result: value, ...meta };
}

/**
 * Run execute_figma code. Resolves to the serialized result (plus
 * journal_entry / _hint / journal_error); rejects with the code's error, whose
 * message names the partial journal entry when one was saved.
 */
export async function runExecute(
  real: PluginAPI,
  req: ExecuteRequest,
  deps: ExecuteDeps = {}
): Promise<unknown> {
  if (req.readOnly === true) {
    const sandbox = createSandbox(real, { readOnly: true, allowFocus: false });
    const value = await withTimeout(req.run(sandbox.figma), req.timeout);
    return safeSerialize(sandbox.unwrap(value));
  }

  const checkpoint = deps.checkpoint ?? null;
  const store = deps.store ?? createJournalStore(real);
  const writer = beginEntry(req.session ?? NO_SESSION, "execute_figma", checkpoint, {
    figma: real,
    store,
  });
  const recorder = createExecuteRecorder(writer);
  const sandbox = createSandbox(real, { readOnly: false, allowFocus: false, recorder });
  recorder.listen(real.currentPage);

  try {
    const run = await runWithJournal(writer, store, async () => {
      try {
        return await withTimeout(req.run(sandbox.figma), req.timeout);
      } finally {
        // nodechange is batched: let pending events arrive before commit.
        await Promise.resolve();
        await Promise.resolve();
        recorder.finish();
      }
    });
    const meta: Record<string, unknown> = {};
    if (run.entry) {
      meta.journal_entry = run.entry.id;
      if (recorder.hasNotJournaled()) meta._hint = notJournaledHint(checkpoint);
    }
    if (run.journalError) meta.journal_error = run.journalError;
    return withMeta(safeSerialize(sandbox.unwrap(run.result)), meta);
  } finally {
    recorder.close();
  }
}
