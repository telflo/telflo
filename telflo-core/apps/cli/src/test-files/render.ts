/*
 * A check's report (check.ts) for people, and as `--json`'s document.
 *
 * The text: each config with its collector, its validation and OTTL lint,
 * then its tests (PASS, FAIL, SKIP, NOT CHECKED) with each failed rule's
 * name and detail, counts only (describeDetail: never a snippet or a
 * sample); then test files with errors, changed YAML no test file points
 * to, removed test files, and one summary line. Every string from the
 * server or a file goes through `cell` (one line, no control characters).
 *
 * The document holds the same lists and a summary; its shape isn't yet
 * documented as stable.
 */

import { cell, describeDetail } from "../ops/test-results.js";
import type { CheckReport, ConfigResult, Outcome, TestResult } from "./check.js";

export interface RunContext {
  mode: "paths" | "changed" | "all";
  ref?: string;
  /** TELFLO_TEST_ALL turned `--changed-since` into a full run. */
  forcedAll?: boolean;
  unmatched: string[];
  removed: string[];
}

export const NO_TEST_CONFIGURATION_LINE = (path: string): string => `${path}: no test configuration found`;
export const REMOVED_LINE = (path: string): string =>
  /\.test\.ya?ml$/.test(path) ? `${path}: test file removed` : `${path}: config removed (nothing is deleted in Telflo)`;

const LABELS: Readonly<Record<Outcome, string>> = { passed: "PASS", failed: "FAIL", skipped: "SKIP", not_checked: "NOT CHECKED" };

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function validationPart(validation: ConfigResult["validation"]): string {
  switch (validation.outcome) {
    case "passed":
      return "valid";
    case "failed":
      return validation.message === undefined ? "invalid" : cell(validation.message);
    case "not_checked":
      return `validation not checked: ${cell(validation.message)}`;
    case "skipped":
      return "validation skipped";
  }
}

function lintPart(lint: ConfigResult["lint"]): string | undefined {
  switch (lint.outcome) {
    case "passed":
      return lint.checked === 0 ? "OTTL: no expressions" : `OTTL: ${counted(lint.checked ?? 0, "expression parses", "expressions parse")}`;
    case "failed":
      return lint.message === undefined ? `OTTL: ${lint.invalid} of ${lint.checked} expressions invalid` : `OTTL failed: ${cell(lint.message)}`;
    case "not_checked":
      return `OTTL not checked: ${cell(lint.message)}`;
    case "skipped":
      return undefined;
  }
}

function testLines(test: TestResult): string[] {
  const suffix = test.outcome === "skipped" || test.outcome === "not_checked" ? `: ${cell(test.message)}` : "";
  const lines = [`  ${LABELS[test.outcome]}  ${cell(test.name)}  ${cell(test.file)}${suffix}`];
  if (test.outcome === "failed") {
    if (test.message !== undefined) lines.push(`        ${cell(test.message)}`);
    for (const result of test.results ?? []) {
      if (result.passed) continue;
      const why = result.error ?? (result.detail === null ? result.advisory : describeDetail(result.detail));
      lines.push(`        ✗ ${cell(result.name)}${why === null ? "" : `: ${cell(why)}`}`);
    }
  }
  return lines;
}

function summaryOf(report: CheckReport) {
  const count = (outcome: Outcome) => report.tests.filter((test) => test.outcome === outcome).length;
  return {
    tests: report.tests.length,
    passed: count("passed"),
    failed: count("failed"),
    notChecked: count("not_checked"),
    skipped: count("skipped"),
    configs: report.configs.length,
    fileErrors: report.fileErrors.length,
  };
}

export function renderReport(report: CheckReport, context: RunContext): string {
  const lines: string[] = [];
  for (const config of report.configs) {
    const version = config.validation.collectorVersion;
    lines.push(`${cell(config.path)}${version === undefined ? "" : ` (collector ${cell(version)})`}`);
    lines.push(`  ${[validationPart(config.validation), lintPart(config.lint)].filter((part) => part !== undefined).join(" · ")}`);
    for (const error of config.validation.errors ?? []) {
      lines.push(`    - ${cell(error.message)}${error.componentPath === null ? "" : ` (${cell(error.componentPath)})`}`);
    }
    for (const test of report.tests.filter((each) => each.config === config.path)) lines.push(...testLines(test));
  }
  for (const error of report.fileErrors) lines.push(`${cell(error.file)}: ${cell(error.message)}`);
  for (const path of context.unmatched) lines.push(NO_TEST_CONFIGURATION_LINE(cell(path)));
  for (const path of context.removed) lines.push(REMOVED_LINE(cell(path)));

  const summary = summaryOf(report);
  const parts = [
    `${counted(summary.tests, "test", "tests")}: ${summary.passed} passed, ${summary.failed} failed, ${summary.notChecked} not checked, ${summary.skipped} skipped`,
    counted(summary.configs, "config", "configs"),
    ...(summary.fileErrors > 0 ? [`${counted(summary.fileErrors, "test file", "test files")} with errors`] : []),
  ];
  if (lines.length > 0) lines.push("");
  lines.push(parts.join(" · "));
  return lines.join("\n");
}

export function reportDocument(report: CheckReport, context: RunContext): object {
  return {
    selection: {
      mode: context.mode,
      ...(context.ref === undefined ? {} : { ref: context.ref }),
      ...(context.forcedAll === true ? { forcedAll: true } : {}),
    },
    configs: report.configs,
    tests: report.tests,
    fileErrors: report.fileErrors,
    unmatched: context.unmatched,
    removed: context.removed,
    summary: summaryOf(report),
  };
}
