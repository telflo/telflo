import { describe, expect, it } from "vitest";
import type { Changes } from "./git.js";
import { selectTestFiles, type IndexedTestFile } from "./select.js";

/* Which test files a change selects: plain data, no I/O. */

const INDEX: IndexedTestFile[] = [
  { path: "configs/logs/tests/pii.test.yaml", config: "configs/logs/config.yaml", samples: ["configs/logs/tests/fixtures/app.json"] },
  { path: "configs/logs/tests/valid.test.yaml", config: "configs/logs/config.yaml", samples: [] },
  { path: "configs/traces/tests/sampling.test.yaml", config: "configs/traces/config.yaml", samples: ["shared/spans.json"] },
  { path: "configs/broken/tests/bad.test.yaml", samples: [], unreadable: true },
];

function changes(changed: string[], deleted: string[] = []): Changes {
  return { changed: new Set(changed), deleted: new Set(deleted) };
}

describe("selectTestFiles", () => {
  it("selects a test file when it, its config or its sample changed", () => {
    expect(selectTestFiles(INDEX, changes(["configs/logs/config.yaml"])).selected).toEqual([
      "configs/logs/tests/pii.test.yaml",
      "configs/logs/tests/valid.test.yaml",
    ]);
    expect(selectTestFiles(INDEX, changes(["shared/spans.json"])).selected).toEqual(["configs/traces/tests/sampling.test.yaml"]);
    expect(selectTestFiles(INDEX, changes(["configs/logs/tests/valid.test.yaml"])).selected).toEqual(["configs/logs/tests/valid.test.yaml"]);
  });

  it("selects a test file whose config was deleted", () => {
    expect(selectTestFiles(INDEX, changes([], ["configs/traces/config.yaml"])).selected).toEqual(["configs/traces/tests/sampling.test.yaml"]);
  });

  it("leaves unrelated test files out", () => {
    expect(selectTestFiles(INDEX, changes(["README.md"])).selected).toEqual([]);
  });

  it("lists changed YAML no test file points to as unmatched, not JSON or test files", () => {
    const selection = selectTestFiles(INDEX, changes(["helm/values.yaml", "ci.yml", "data.json", "configs/logs/config.yaml", "configs/new/tests/x.test.yaml"]));
    expect(selection.unmatched).toEqual(["ci.yml", "helm/values.yaml"]);
  });

  it("lists deleted test files as removed, not deleted YAML as unmatched", () => {
    const selection = selectTestFiles(INDEX, changes([], ["configs/old/tests/a.test.yaml", "old.yaml"]));
    expect(selection.removed).toEqual(["configs/old/tests/a.test.yaml"]);
    expect(selection.unmatched).toEqual([]);
  });

  it("selects an unreadable test file only when it changed itself", () => {
    expect(selectTestFiles(INDEX, changes(["configs/broken/config.yaml"])).selected).toEqual([]);
    expect(selectTestFiles(INDEX, changes(["configs/broken/tests/bad.test.yaml"])).selected).toEqual(["configs/broken/tests/bad.test.yaml"]);
  });
});
