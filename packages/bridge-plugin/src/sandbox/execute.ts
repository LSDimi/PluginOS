// execute_figma: runs the agent's code against the sandbox proxy and, unless
// the call is readOnly, journals it best-effort (Plan 2, Task 5):
//   - journaled props set through the proxy record before/after values;
//   - created/removed ids come from the proxy (create*/remove()) and from
//     NodeChangeEvent CREATE/DELETE on the current page and on every page the
//     code loads (page.loadAsync()), deduped by id; REMOTE changes are ignored;
//     an id both created and removed in one call is dropped from both;
//   - any other write is listed in `notJournaled` ("<prop> on <id>",
//     "<method>() on <id>"), at most 20 items, then "… and N more".
// Commit, save and stamp follow runWithJournal (partial entry on throw, the
// error names the entry, a failed save becomes `journal_error`). The script's
// value is never reshaped: journal fields come back as `meta` (Ruling 17).
import type { SessionContext } from "@pluginos/shared";
import { NO_SESSION } from "../operations/context";
import { safeSerialize } from "../utils/serializer";
import {
  beginEntry,
  isSceneNode,
  runWithJournal,
  safeRead,
  subtreeIds,
  type JournalWriter,
} from "../journal/journal";
import { createJournalStore, type JournalStore } from "../journal/store";
import { createSandbox, type Recorder } from "./figma-proxy";

export const NOT_JOURNALED_MAX = 20;

/** Parent calls that move nodes in the tree (`what` = "<method>()"). */
const TREE_MOVE_RE = /^(appendChild|insertChild)\(\)$/;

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

interface ExecuteRecorder extends Recorder {
  /** Listen to a page's nodechange (once per page). */
  listen(page: any): void;
  /**
   * Stop taking events, then hand created/removed to the writer, netting out
   * ids found in both (Ruling 18), and flush the "… and N more" marker.
   * Call once, before commit.
   */
  finish(): void;
  /** Remove every listener (after commit). */
  close(): void;
  hasNotJournaled(): boolean;
}

interface NodeInfo {
  name?: string;
  type?: string;
  scene: boolean;
}

function createExecuteRecorder(writer: JournalWriter): ExecuteRecorder {
  const info = new Map<string, NodeInfo>();
  const notes = new Set<string>();
  let overflow = 0;
  let closed = false;
  const pages = new Map<any, (event: any) => void>();
  const created: string[] = [];
  // Created nodes seen live (proxy result or nodechange), for the stamp.
  const createdNodes = new Map<string, any>();
  // Descendants of each created node at creation time (Ruling 24).
  const subtrees = new Map<string, string[]>();
  const removed = new Map<string, BaseNode>();

  /** Capture name/type/scene while the node is readable; keep earlier values otherwise. */
  function remember(node: any, scene?: boolean): void {
    if (!node || typeof node.id !== "string") return;
    const type = safeRead(node, "type");
    if (typeof type === "string") {
      const name = safeRead(node, "name");
      info.set(node.id, {
        name: typeof name === "string" ? name : undefined,
        type,
        scene: scene ?? isSceneNode(node),
      });
    } else if (!info.has(node.id)) {
      info.set(node.id, { scene: scene === true });
    }
  }

  function note(what: string): void {
    if (notes.has(what)) return;
    notes.add(what);
    if (notes.size <= NOT_JOURNALED_MAX) writer.notJournaled(what);
    else overflow++;
  }

  function addCreated(id: string): void {
    if (created.indexOf(id) === -1) created.push(id);
  }

  /** A removed scene node: only `id` is safe to read; use what was captured earlier. */
  function addRemoved(node: any): void {
    if (removed.has(node.id)) return;
    const known = info.get(node.id);
    const name = known?.name ?? safeRead(node, "name");
    const type = known?.type ?? safeRead(node, "type");
    removed.set(node.id, {
      id: node.id,
      name: typeof name === "string" ? name : "",
      type: typeof type === "string" ? type : "UNKNOWN",
      parent: null,
    } as unknown as BaseNode);
  }

  function onNodeChange(event: any): void {
    if (closed || !event || !Array.isArray(event.nodeChanges)) return;
    for (const change of event.nodeChanges) {
      if (!change || typeof change.id !== "string" || change.origin === "REMOTE") continue;
      if (change.type === "CREATE") {
        // nodechange reports scene nodes of the page only.
        if (change.node) {
          remember(change.node, true);
          if (!createdNodes.has(change.id)) createdNodes.set(change.id, change.node);
        }
        addCreated(change.id);
      } else if (change.type === "DELETE") {
        // A DELETE'd node is already removed: only its id is safe to read.
        addRemoved({ id: change.id });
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
      if (node) {
        remember(node, true);
        createdNodes.set(id, node);
        if (!subtrees.has(id)) subtrees.set(id, subtreeIds(node));
      }
      addCreated(id);
    },
    beforeRemove(node) {
      remember(node);
    },
    removed(n) {
      const node = n as any;
      if (!node || typeof node.id !== "string") return;
      const known = info.get(node.id);
      const type = known?.type ?? safeRead(node, "type");
      if (type === "DOCUMENT") return;
      if (type === "PAGE") {
        note("page removal");
        return;
      }
      // Styles and other non-scene objects (Ruling 9).
      if (!(known ? known.scene : "parent" in node)) {
        note(`removed ${node.id}`);
        return;
      }
      addRemoved(node);
    },
    untracked(node, what, args) {
      // A tree move between nodes this entry created: revert removes them
      // anyway, so there is nothing to journal. A moved pre-existing node
      // (or a pre-existing parent) is still noted.
      if (TREE_MOVE_RE.test(what) && created.indexOf(node.id) !== -1) {
        const moved = (args ?? []).filter(
          (a): a is { id: string } =>
            a !== null && typeof a === "object" && typeof (a as any).id === "string"
        );
        if (moved.length > 0 && moved.every((c) => created.indexOf(c.id) !== -1)) return;
      }
      note(`${what} on ${node.id}`);
    },
    pageLoaded: listen,
    listen,
    finish() {
      if (closed) return;
      // Events after this point belong to no entry (the commit follows).
      closed = true;
      for (const id of created) {
        // Netted ids (Ruling 18) are dropped from the values too.
        if (removed.has(id)) writer.drop(id);
        else writer.created(id, createdNodes.get(id), subtrees.get(id) ?? []);
      }
      for (const [id, stub] of removed) if (created.indexOf(id) === -1) writer.removed(stub);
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

// On timeout this rejects; in a write call the caller then commits what was
// journaled so far as a partial entry. The user's code is not stopped
// (JavaScript cannot cancel it): it keeps running, and anything it changes
// after the partial commit is not journaled (the recorder is finished and
// closed) and not stamped. Only the checkpoint covers those later changes.
export function timeoutText(
  timeout: number,
  checkpoint: string | null,
  readOnly: boolean = false
): string {
  const head = `Execution timed out after ${timeout} ms. The script may still be running`;
  // A readOnly script cannot change the file, so there is nothing to journal.
  if (readOnly) return `${head}; check the file.`;
  const restore = checkpoint
    ? `Check the file, or restore checkpoint ${checkpoint} if one was saved.`
    : "Check the file.";
  return `${head}; changes it makes from now on are not journaled. ${restore}`;
}

function withTimeout<T>(
  p: Promise<T>,
  timeout: number,
  checkpoint: string | null = null,
  readOnly: boolean = false
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(timeoutText(timeout, checkpoint, readOnly))),
      timeout
    );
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

export interface ExecuteOutcome {
  /** The script's serialized return value, never reshaped (Ruling 17). */
  value: unknown;
  /** Journal fields sent beside the value: journal_entry, _hint, journal_error. */
  meta: Record<string, string>;
}

/**
 * Run execute_figma code. Resolves to the serialized value plus journal meta;
 * rejects with the code's error, whose message names the partial journal entry
 * when one was saved (and carries the not-journaled hint when relevant).
 */
export async function runExecute(
  real: PluginAPI,
  req: ExecuteRequest,
  deps: ExecuteDeps = {}
): Promise<ExecuteOutcome> {
  if (req.readOnly === true) {
    const sandbox = createSandbox(real, { readOnly: true, allowFocus: false });
    const value = await withTimeout(req.run(sandbox.figma), req.timeout, null, true);
    return { value: safeSerialize(sandbox.unwrap(value)), meta: {} };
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
    let run;
    try {
      run = await runWithJournal(writer, store, async () => {
        try {
          return await withTimeout(req.run(sandbox.figma), req.timeout, checkpoint);
        } finally {
          // nodechange is batched: let pending events arrive before commit.
          await Promise.resolve();
          await Promise.resolve();
          recorder.finish();
        }
      });
    } catch (err) {
      if (recorder.hasNotJournaled() && err instanceof Error) {
        try {
          err.message = `${err.message} ${notJournaledHint(checkpoint)}`;
        } catch {
          // a frozen error keeps its own message
        }
      }
      throw err;
    }
    const meta: Record<string, string> = {};
    if (run.entry) {
      meta.journal_entry = run.entry.id;
      if (recorder.hasNotJournaled()) meta._hint = notJournaledHint(checkpoint);
    }
    if (run.journalError) meta.journal_error = run.journalError;
    return { value: safeSerialize(sandbox.unwrap(run.result)), meta };
  } finally {
    recorder.close();
  }
}
