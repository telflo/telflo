import { TelfloApiError } from "../api/errors.js";
import { rulePlace, TestSpecError } from "./test-spec.js";

/*
 * The API's refusal of one of a spec's rules, named as the spec names it
 * (row 6.20), so the CLI and the MCP server word it alike. The rule checks
 * are the API's own; this only says which rule, and which of its fields.
 */

/** The spec's own field names for an issue's path below a rule (`ottl.count.value` is `count.value`). */
const RULE_FIELDS = new Set(["name", "context", "quantifier", "condition", "expression", "count", "operator", "value", "value2"]);

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function specFieldOf(path: readonly unknown[]): string | undefined {
  const parts = path[0] === "ottl" ? path.slice(1) : path;
  if (parts.length === 0 || !parts.every((part) => typeof part === "string" && RULE_FIELDS.has(part))) return undefined;
  return parts.join(".");
}

/**
 * A 400 refusing one of the spec's rules, as a TestSpecError naming its
 * place (its `cause` the refusal): `validation_rule_invalid` with its
 * `ruleIndex` (the evaluator's problems quote the rule, so only their
 * fields are named), or `invalid_request` whose issue is at `rules.N…`.
 * Undefined for any other error, a 401 or 403 included.
 */
export function specRuleRefusal(error: unknown): TestSpecError | undefined {
  if (!(error instanceof TelfloApiError) || error.status !== 400) return undefined;
  if (error.code === "validation_rule_invalid") {
    const details = error.details as { ruleIndex?: unknown; problems?: unknown } | undefined;
    if (!isIndex(details?.ruleIndex)) return undefined;
    const fields = Array.isArray(details.problems)
      ? details.problems
          .map((problem: unknown) => (problem as { field?: unknown } | null)?.field)
          .map((field) => (typeof field === "string" ? specFieldOf(field.split(".")) : undefined))
          .filter((field): field is string => field !== undefined)
      : [];
    const where = fields.length === 0 ? "" : ` (${[...new Set(fields)].join(", ")})`;
    const place = rulePlace(details.ruleIndex);
    return new TestSpecError(`${place} isn't a valid rule${where}: the server's rule check refused it.`, place, { cause: error });
  }
  if (error.code === "invalid_request" && Array.isArray(error.details)) {
    for (const issue of error.details as unknown[]) {
      const path = (issue as { path?: unknown } | null)?.path;
      if (!Array.isArray(path) || path[0] !== "rules" || !isIndex(path[1])) continue;
      const place = rulePlace(path[1], specFieldOf(path.slice(2)));
      return new TestSpecError(`the server refused ${place}.`, place, { cause: error });
    }
  }
  return undefined;
}
