import { PRELUDE_SOURCE } from "./source.js";
import { getPackageVersion } from "../version.js";

export const PRELUDE_VERSION: string = getPackageVersion();

const RESOLVED_PRELUDE = PRELUDE_SOURCE.replace("__PRELUDE_VERSION__", PRELUDE_VERSION);
const PRELUDE_LINES = RESOLVED_PRELUDE.split("\n").length;

export function wrapScript(userJs: string): { wrapped: string; preludeLineCount: number } {
  return {
    wrapped: RESOLVED_PRELUDE + userJs,
    preludeLineCount: PRELUDE_LINES - 1,
  };
}
