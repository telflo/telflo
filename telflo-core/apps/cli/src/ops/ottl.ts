/*
 * `telflo ottl lint`'s request and its rendering; the call is the client's
 * (`api.ottl.lint`). Without `--context` the input is a collector
 * configuration's YAML; with it, raw expressions (`--expr`, and one a line
 * from the input). The limits on how many and how long are the API's: it
 * refuses more (400 `invalid_request`, a usage error). Nothing here prints;
 * expressions are configuration text and never reach an error's message.
 */

import { splitExpressions, type BodyOf, type ReplyOf } from "@telflo/client";
import { everyOf } from "../choices.js";
import { EXIT, ExitError, terminalText } from "../output.js";

type LintRequest = BodyOf<"lintOttl">;
type ExpressionsRequest = Extract<LintRequest, { context: unknown }>;
export type OttlContext = ExpressionsRequest["context"];

/** `--context`'s choices: the API's OTTL contexts. */
export const OTTL_CONTEXTS = everyOf<OttlContext>()(["log", "span", "spanevent", "metric", "datapoint", "resource", "scope"]);

type ReplyKind = ReplyOf<"lintOttl">["items"][number]["kind"];

/** What raw expressions are: every kind a reply names, and `value` (the same as `valueExpression`). */
export const OTTL_KINDS = everyOf<ReplyKind | "value">()(["condition", "statement", "value", "valueExpression"]);

export type OttlKind = (typeof OTTL_KINDS)[number];

export interface OttlLintOptions {
  /** Lint raw expressions against this context; without it the input is a collector configuration. */
  context?: OttlContext;
  /** What the raw expressions are (condition by default). */
  kind?: OttlKind;
  /** Inline expressions (repeatable). */
  expr?: string[];
}

export const EXPR_NEEDS_CONTEXT_MESSAGE = `--expr needs --context <context> (${OTTL_CONTEXTS.join(", ")}).`;
export const NO_INPUT_MESSAGE = "Give a collector configuration's file (or - for stdin), or --context with expressions.";
export const NOTHING_TO_LINT_MESSAGE = "Nothing to lint: give --expr '<ottl>' or a file with one expression a line.";

/** The lint's body from the input (a file's text, or null) and the flags; a usage error (exit 2) before any call. */
export function buildLintBody(input: string | null, options: OttlLintOptions): LintRequest {
  const inline = options.expr ?? [];
  if (options.context === undefined) {
    if (inline.length > 0) throw new ExitError(EXPR_NEEDS_CONTEXT_MESSAGE, EXIT.USAGE);
    if (input === null) throw new ExitError(NO_INPUT_MESSAGE, EXIT.USAGE);
    return { yaml: input };
  }
  const expressions = [...inline, ...(input === null ? [] : splitExpressions(input))];
  if (expressions.length === 0) throw new ExitError(NOTHING_TO_LINT_MESSAGE, EXIT.USAGE);
  const kind = options.kind ?? "condition";
  if (kind === "statement") return { context: options.context, statements: expressions };
  if (kind === "condition") return { context: options.context, conditions: expressions };
  return { context: options.context, valueExpressions: expressions };
}

/** The verdict, one line per expression (its input and error flattened by terminalText), then a summary. */
export function renderLint(result: ReplyOf<"lintOttl">): string {
  const lines: string[] = [];
  for (const item of result.items) {
    lines.push(`${item.valid ? "ok  " : "FAIL"} ${terminalText(item.location ?? `${item.kind}[${item.index}]`)}`);
    lines.push(`      ${terminalText(item.input)}`);
    if (item.error !== null) lines.push(`      error: ${terminalText(item.error)}`);
    if (item.note !== null) lines.push(`      note:  ${terminalText(item.note)}`);
  }
  for (const skipped of result.skipped) lines.push(`skip  ${terminalText(skipped)}`);
  const invalid = result.items.filter((item) => !item.valid).length;
  const version = result.ottlVersion === null ? "" : ` (OTTL ${terminalText(result.ottlVersion)})`;
  if (result.checked === 0) lines.push("No OTTL expressions found.");
  else if (invalid > 0) lines.push(`${invalid} of ${result.checked} expressions invalid${version}.`);
  else lines.push(`All ${result.checked} expressions parse${version}.`);
  return lines.join("\n");
}
