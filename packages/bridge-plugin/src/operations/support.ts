// Helpers shared by the Plan 4 operations (new Figma surfaces, editors).
import type { EditorType } from "@pluginos/shared";

/** Every editor PluginOS 1.0 runs in (Dev Mode is out of scope). */
export const ALL_EDITORS: EditorType[] = ["figma", "figjam", "slides", "buzz"];

/** The coded error for a Figma feature that is missing or gated in this file or account. */
export function unsupported(reason: string): {
  error: "unsupported";
  reason: string;
  _hint: string;
} {
  return {
    error: "unsupported",
    reason,
    _hint: `This Figma feature is not available in this file or account: ${reason}`,
  };
}

export type ParsedParam<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: { error: "invalid_param"; param: string; reason: string; _hint: string };
    };

/** Parse a structured param passed as a JSON string; a failure is a coded `invalid_param`. */
export function parseJsonParam<T>(value: unknown, param: string): ParsedParam<T> {
  const fail = (reason: string): ParsedParam<T> => ({
    ok: false,
    error: {
      error: "invalid_param",
      param,
      reason,
      _hint: `Pass \`${param}\` as a valid JSON string.`,
    },
  });
  if (typeof value !== "string") return fail("expected a JSON string");
  try {
    return { ok: true, value: JSON.parse(value) as T };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "invalid JSON");
  }
}

/** True when every member along `path` exists, e.g. `hasApi(figma, "motion", "figmaAnimationStyles")`. */
export function hasApi(obj: unknown, ...path: string[]): boolean {
  let cur: any = obj;
  if (path.length === 0) return cur !== null && cur !== undefined;
  for (const key of path) {
    if (cur === null || cur === undefined) return false;
    try {
      cur = cur[key];
    } catch {
      return false;
    }
    if (cur === null || cur === undefined) return false;
  }
  return true;
}

/**
 * A read-back `variableWidthStrokeProperties` value made writable. Figma reads
 * a preset as `{widthProfile, variableWidthPoints}` but only accepts points with
 * `widthProfile: "CUSTOM"` ("Unrecognized key" otherwise), and never `null`.
 * Returns null when there is nothing writable (the caller then skips the write).
 */
export function writableVariableWidth(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.widthProfile === "CUSTOM" || !("variableWidthPoints" in v)) return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v)) if (k !== "variableWidthPoints") out[k] = v[k];
  return out;
}

export type Raced<T> = { ok: true; value: T } | { ok: false; timedOut: boolean; error?: unknown };

/**
 * Race a Figma call that can hang (some APIs never resolve in some accounts)
 * against a timeout; never throws.
 */
export function raceWithTimeout<T>(call: () => Promise<T> | T, ms: number): Promise<Raced<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, timedOut: true }), ms);
    let p: Promise<T>;
    try {
      p = Promise.resolve(call());
    } catch (error) {
      clearTimeout(timer);
      resolve({ ok: false, timedOut: false, error });
      return;
    }
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      (error) => {
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false, error });
      }
    );
  });
}
