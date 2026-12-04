/*
 * OTTL expressions given as text, one a line (a file, or stdin), as
 * `POST /ottl/lint` takes them: a list. How many and how long are the
 * API's to refuse.
 */

/** One expression a line: each trimmed, blank lines and `#` comments left out. */
export function splitExpressions(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}
