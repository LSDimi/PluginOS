export const RESULT_CAP_BYTES = 49152;

const MAX_DEPTH = 3;
const PREVIEW_CHARS = 2048;
/** Room for top-level scalars kept beside the preview. */
const SCALARS_BYTES = 1024;
const SCALAR_STRING_MAX = 200;
const NARROW = "Narrow with scope, node_ids or page_name, or page with start.";

type ArrayRef = { path: string[]; parent: Record<string, unknown>; key: string; arr: unknown[] };

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Arrays reachable through plain objects within MAX_DEPTH path segments. */
function collectArrays(
  obj: Record<string, unknown>,
  path: string[] = [],
  out: ArrayRef[] = []
): ArrayRef[] {
  for (const [key, val] of Object.entries(obj)) {
    if (Array.isArray(val)) out.push({ path: [...path, key], parent: obj, key, arr: val });
    else if (isPlainObject(val) && path.length + 1 < MAX_DEPTH) {
      collectArrays(val, [...path, key], out);
    }
  }
  return out;
}

function largest(refs: ArrayRef[]): ArrayRef | undefined {
  let best: ArrayRef | undefined;
  let bestSize = -1;
  for (const r of refs) {
    if (r.arr.length === 0) continue;
    const s = bytes(r.arr);
    if (s > bestSize) {
      best = r;
      bestSize = s;
    }
  }
  return best;
}

/** Keep a tool result within maxBytes by halving its largest arrays; else return a preview. */
export function capResult(
  obj: Record<string, unknown>,
  maxBytes = RESULT_CAP_BYTES,
  narrow = NARROW
): Record<string, unknown> {
  const originalBytes = bytes(obj);
  if (originalBytes <= maxBytes) return obj;

  const work = structuredClone(obj);
  const prior = typeof work._hint === "string" ? `${work._hint} ` : "";
  const first = largest(collectArrays(work));
  if (first) {
    const hintPath = first.path.join(".");
    const originalLen = first.arr.length;
    const build = (): Record<string, unknown> => {
      const shown = (first.parent[first.key] as unknown[]).length;
      return {
        ...work,
        truncated: true,
        _hint: `${prior}Result cut to 48 KB: ${hintPath} shows ${shown} of ${originalLen}. ${narrow}`,
      };
    };
    for (;;) {
      const candidate = build();
      if (bytes(candidate) <= maxBytes) return candidate;
      const target = largest(collectArrays(work));
      if (!target) break;
      target.parent[target.key] = target.arr.slice(0, Math.floor(target.arr.length / 2));
    }
  }

  // Keep the short top-level facts (journal_entry, _note, cancelled, ...).
  const kept: Record<string, unknown> = {};
  let used = 0;
  for (const [key, val] of Object.entries(obj)) {
    if (key === "_hint") continue;
    const scalar =
      typeof val === "number" ||
      typeof val === "boolean" ||
      (typeof val === "string" && val.length <= SCALAR_STRING_MAX);
    if (!scalar) continue;
    const cost = bytes({ [key]: val });
    if (used + cost > SCALARS_BYTES) continue;
    kept[key] = val;
    used += cost;
  }
  return {
    ...kept,
    truncated: true,
    bytes: originalBytes,
    preview: JSON.stringify(obj).slice(0, PREVIEW_CHARS),
    _hint: `${prior}Result over 48 KB and not reducible; narrow the request.`,
  };
}
