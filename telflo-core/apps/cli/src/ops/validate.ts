/*
 * Validation's words and the collector's errors, for `validate`, `config
 * push`, `ottl lint` and `test`; the calls are the client's
 * (`api.validation.validate`, `validateAnonymous`). The collector's errors
 * (which can quote the text) are configuration text: they go to the
 * command's own output only, never into an error's message.
 */

import type { TelfloApiError } from "@telflo/client";
import { endingOf, ExitError, terminalText } from "../output.js";

/**
 * A 400 naming a collector the catalog doesn't offer (its version or its
 * distribution): a usage error, exit 2, its code and status kept, for
 * `validate` and `test` alike (a deliberate mapping).
 */
export const COLLECTOR_REFUSED_CODES: ReadonlySet<string> = new Set([
  "collector_distribution_unknown",
  "collector_version_unknown",
  "collector_version_retired",
]);

/** One of the collector's errors, as a reply or a 422's `details.errors` carries it. */
export interface ValidationErrorLine {
  message: string;
  componentPath: string | null;
}

/** A 422 `configuration_invalid`'s `details.errors`, read defensively: anything not an error of the collector's is left out. */
export function validationErrorsOf(details: unknown): ValidationErrorLine[] {
  const errors = (details as { errors?: unknown } | null | undefined)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((error: unknown) => {
    const { message, componentPath } = (error ?? {}) as { message?: unknown; componentPath?: unknown };
    if (typeof message !== "string") return [];
    return [{ message, componentPath: typeof componentPath === "string" ? componentPath : null }];
  });
}

/**
 * An API refusal (or a CLI ending) reworded: only its message changes,
 * `words` wrapping the ending's own; the exit code, the code and the status
 * are `endingOf`'s, so a 401 still exits 3 with "Run telflo login." and a
 * read-only token's 403 still says so. The deliberate mappings (a 400 about
 * the request to exit 2, an invalid configuration's 422 to exit 4) don't use
 * it.
 */
export function rewordedError(error: TelfloApiError | ExitError, words: (message: string) => string): ExitError {
  const ending = endingOf(error);
  return new ExitError(words(ending.message), ending.exitCode, ending.code, ending.status ?? undefined);
}

/** The errors as the terminal shows them: one indented line each, the component's path after it, control characters out. */
export function renderValidationErrors(errors: readonly ValidationErrorLine[]): string[] {
  return errors.map(
    (error) => `  - ${terminalText(error.message)}${error.componentPath === null ? "" : ` (${terminalText(error.componentPath)})`}`,
  );
}

/** A collector pin in human words: "otelcol-contrib 0.120.0" (both the server's strings, through terminalText). */
export function describePin(pin: { collectorVersion: string; distribution: string }): string {
  return `${terminalText(pin.distribution)} ${terminalText(pin.collectorVersion)}`;
}
