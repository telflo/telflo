/*
 * The flows commands' checks and shaping; the calls are the client's
 * (`api.flows.list`, `api.flows.get`). Flows are global: the client sends
 * them no organization. Nothing here prints.
 */

import { EXIT, ExitError } from "../output.js";

export const SLUG_NEEDED_MESSAGE = "The flow's slug can't be empty (telflo flows list shows them).";
export const DOT_SLUG_MESSAGE = "A name or id can't be . or ..";

/** A flow's slug as given: an empty one, or `.` or `..` (which a URL would resolve away), is a usage error (exit 2) before the login is read. */
export function requireSlug(slug: string): string {
  if (slug === "") throw new ExitError(SLUG_NEEDED_MESSAGE, EXIT.USAGE);
  if (slug === "." || slug === "..") throw new ExitError(DOT_SLUG_MESSAGE, EXIT.USAGE);
  return slug;
}

/** A flow's YAML as `flows get --yaml` writes it: ending with one newline, so a file or a pipe ends cleanly. */
export function flowYamlOf(yaml: string): string {
  return yaml.endsWith("\n") ? yaml : `${yaml}\n`;
}
