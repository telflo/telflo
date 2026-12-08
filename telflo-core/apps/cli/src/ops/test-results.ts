/*
 * A test run's results as the CLI prints them: server text made one safe
 * line (`cell`), a failed rule's detail in a few words (counts, never a
 * snippet or a sample), and each rule named. Shared by `telflo test`'s
 * single run and its runs over test files (test-files/).
 */

import type { TestRun } from "@telflo/client";
import { terminalText } from "../output.js";

type RuleResult = NonNullable<TestRun["validationResults"]>[number];

/** A cell's most characters in the human table (`--json` has them whole). */
const MAXIMUM_CELL_LENGTH = 300;

/**
 * Server text (or a spec's) as one line for the terminal: C0 and C1 control
 * characters out (no escape sequence reaches the terminal), long text cut.
 * Every server string printed outside `--json` goes through it; `--output`
 * writes the run's output as it is.
 */
export function cell(text: string | null | undefined): string {
  if (text === null || text === undefined) return "";
  // Line breaks and tabs become spaces (one line), then terminalText removes every other control character.
  const flat = terminalText(text.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")).trim();
  return flat.length > MAXIMUM_CELL_LENGTH ? `${flat.slice(0, MAXIMUM_CELL_LENGTH)}…` : flat;
}

/** A result's detail in a few words: its kind and counts, never its snippets or samples. */
export function describeDetail(detail: RuleResult["detail"]): string {
  if (detail === null) return "";
  switch (detail.kind) {
    case "no_match":
      return `no match in ${detail.source} (${detail.searchedCharacters} characters searched)`;
    case "unexpected_match":
      return `${detail.totalMatchCount}${detail.moreMatches ? "+" : ""} unexpected matches in ${detail.source}`;
    case "record_mismatch":
      return `${detail.missCount} of ${detail.totalCount} ${detail.context} records missed (${detail.matchedCount} matched)`;
    case "distinct_mismatch":
      return `${detail.distinctCount} distinct values in ${detail.matchedCount} of ${detail.totalCount} records`;
  }
}

/** A rule's result with the name the person knows it by: its own, or `rule N` when it has none. */
export type NamedResult = RuleResult;

export function namedResults(results: TestRun["validationResults"]): NamedResult[] {
  return (results ?? []).map((result) => ({ ...result, name: result.name === "" ? `rule ${result.position}` : result.name }));
}
