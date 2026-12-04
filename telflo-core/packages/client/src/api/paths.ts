import { TelfloArgumentError } from "./errors.js";

/*
 * A path's parameters, put into its template: each percent-encoded, a `.` or
 * `..` refused (a URL would resolve it, even as `%2E`, moving the request to
 * another route). A validation pipeline's name keeps its `/` (`logs/otlp`):
 * the route's last parameter takes the rest of the path.
 */

/** The parameters whose value keeps its `/`. */
const SLASHED = new Set(["pipeline"]);

function isDotSegment(value: string): boolean {
  return value === "." || value === "..";
}

/** One parameter's value as the path holds it. */
export function encodeParameter(name: string, value: unknown): string {
  const text = String(value);
  if (SLASHED.has(name)) {
    if (text.split("/").some(isDotSegment)) throw new TelfloArgumentError(`A ${name}'s name can't hold a . or .. part.`);
    return encodeURIComponent(text).replace(/%2F/gi, "/");
  }
  if (isDotSegment(text)) throw new TelfloArgumentError(`A ${name} can't be . or ..`);
  return encodeURIComponent(text);
}

/** openapi-fetch's pathSerializer: every `{name}` in the template replaced. */
export function serializePath(template: string, parameters: Record<string, unknown>): string {
  return template.replace(/\{([^}]+)\}/g, (match, name: string) =>
    name in parameters ? encodeParameter(name, parameters[name]) : match,
  );
}
