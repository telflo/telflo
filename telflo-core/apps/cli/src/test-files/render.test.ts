import { describe, expect, it } from "vitest";
import type { CheckReport, ConfigResult, TestResult } from "./check.js";
import { renderReport, reportDocument, type RunContext } from "./render.js";

/* A check's report as text and as the --json document. */

const CONTEXT: RunContext = { mode: "paths", unmatched: [], removed: [] };

const CONFIG: ConfigResult = {
  path: "configs/logs/config.yaml",
  validation: { outcome: "passed", collectorVersion: "0.147.0" },
  lint: { outcome: "passed", checked: 12, invalid: 0 },
  testFiles: ["configs/logs/tests/pii.test.yaml"],
};

const PASSED: TestResult = { file: "configs/logs/tests/pii.test.yaml", name: "emails are masked", config: CONFIG.path, outcome: "passed", status: "succeeded" };

const FAILED: TestResult = {
  file: "configs/logs/tests/pii.test.yaml",
  name: "DEBUG logs are dropped",
  config: CONFIG.path,
  outcome: "failed",
  status: "validation_failed",
  results: [
    { id: "r1", position: 1, name: "nothing comes out", passed: false, error: null, advisory: null,
      detail: { kind: "record_mismatch", context: "log", totalCount: 4, matchedCount: 0, missCount: 4, misses: [] } },
    { id: "r2", position: 2, name: "rule 2", passed: true, error: null, advisory: null, detail: null },
  ],
};

function report(extra: Partial<CheckReport> = {}): CheckReport {
  return { configs: [CONFIG], tests: [PASSED], fileErrors: [], ...extra };
}

describe("renderReport", () => {
  it("renders a passing config and its tests", () => {
    const lines = renderReport(report(), CONTEXT).split("\n");
    expect(lines[0]).toBe("configs/logs/config.yaml (collector 0.147.0)");
    expect(lines[1]).toBe("  valid · OTTL: 12 expressions parse");
    expect(lines[2]).toBe("  PASS  emails are masked  configs/logs/tests/pii.test.yaml");
  });

  it("renders a failed rule's detail under its test", () => {
    const text = renderReport(report({ tests: [PASSED, FAILED] }), CONTEXT);
    expect(text).toContain("  FAIL  DEBUG logs are dropped  configs/logs/tests/pii.test.yaml");
    expect(text).toContain("        ✗ nothing comes out: 4 of 4 log records missed (0 matched)");
    expect(text).not.toContain("rule 2");
  });

  it("renders an invalid config's errors, a lint failure and skipped tests", () => {
    const invalid: ConfigResult = {
      ...CONFIG,
      validation: { outcome: "failed", collectorVersion: "0.147.0", errors: [{ message: "unknown receiver", componentPath: "receivers.x" }] },
      lint: { outcome: "passed", checked: 3, invalid: 1 },
    };
    const skipped: TestResult = { ...PASSED, outcome: "skipped", message: "not run: the config is invalid" };
    const text = renderReport(report({ configs: [{ ...invalid, lint: { outcome: "failed", checked: 3, invalid: 1 } }], tests: [skipped] }), CONTEXT);
    expect(text).toContain("  invalid · OTTL: 1 of 3 expressions invalid");
    expect(text).toContain("    - unknown receiver (receivers.x)");
    expect(text).toContain("  SKIP  emails are masked  configs/logs/tests/pii.test.yaml: not run: the config is invalid");
  });

  it("renders what couldn't be checked", () => {
    const config: ConfigResult = { ...CONFIG, validation: { outcome: "not_checked", message: "Validation is unavailable." }, lint: { outcome: "skipped" } };
    const test: TestResult = { ...PASSED, outcome: "not_checked", message: "Testing is unavailable." };
    const text = renderReport(report({ configs: [config], tests: [test] }), CONTEXT);
    expect(text).toContain("  validation not checked: Validation is unavailable.");
    expect(text).toContain("  NOT CHECKED  emails are masked  configs/logs/tests/pii.test.yaml: Testing is unavailable.");
  });

  it("renders file errors, unmatched and removed paths", () => {
    const text = renderReport(report({ fileErrors: [{ file: "configs/x/tests/a.test.yaml", message: "config not found: configs/x/config.yaml" }] }), {
      ...CONTEXT,
      unmatched: ["helm/values.yaml"],
      removed: ["configs/old/tests/a.test.yaml"],
    });
    expect(text).toContain("configs/x/tests/a.test.yaml: config not found: configs/x/config.yaml");
    expect(text).toContain("helm/values.yaml: no test configuration found");
    expect(text).toContain("configs/old/tests/a.test.yaml: test file removed");
    expect(renderReport(report(), { ...CONTEXT, removed: ["configs/gone"] })).toContain("configs/gone: config removed (nothing is deleted in Telflo)");
  });

  it("the summary counts each outcome", () => {
    const tests: TestResult[] = [PASSED, FAILED, { ...PASSED, outcome: "not_checked" }, { ...PASSED, outcome: "skipped" }];
    const lines = renderReport(report({ tests, fileErrors: [{ file: "f", message: "m" }] }), CONTEXT).split("\n");
    expect(lines.at(-1)).toBe("4 tests: 1 passed, 1 failed, 1 not checked, 1 skipped · 1 config · 1 test file with errors");
  });

  it("control characters from the server never reach the text", () => {
    const test: TestResult = { ...PASSED, outcome: "not_checked", message: "\u001b[31mred\u001b[0m" };
    const text = renderReport(report({ tests: [test] }), CONTEXT);
    expect(text).not.toContain("\u001b");
    expect(text).toContain("red");
  });
});

describe("reportDocument", () => {
  it("the JSON document carries every list and the summary", () => {
    const document = reportDocument(report({ tests: [PASSED, FAILED] }), { mode: "changed", ref: "main", unmatched: ["a.yaml"], removed: [] });
    expect(document).toEqual({
      selection: { mode: "changed", ref: "main" },
      configs: [CONFIG],
      tests: [PASSED, FAILED],
      fileErrors: [],
      unmatched: ["a.yaml"],
      removed: [],
      summary: { tests: 2, passed: 1, failed: 1, notChecked: 0, skipped: 0, configs: 1, fileErrors: 0 },
    });
  });

  it("says when a full run was forced", () => {
    expect(reportDocument(report(), { mode: "all", forcedAll: true, unmatched: [], removed: [] })).toMatchObject({ selection: { mode: "all", forcedAll: true } });
  });
});
