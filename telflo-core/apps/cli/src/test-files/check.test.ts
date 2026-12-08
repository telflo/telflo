import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkflows, TelfloApiError, type TelfloApi, type TestRun } from "@telflo/client";
import { fakeApi, refusal, type FakeApi } from "../../tests/fake-api.js";
import type { Client } from "../client.js";
import { checkTestFiles, exitCodeOf, type CheckOptions, type CheckReport, type TestFileInput } from "./check.js";

/*
 * The runner against a fake TelfloApi, the client's runTests and waitForRun
 * over it on an instant clock: what is validated, linted and queued, and
 * each outcome.
 */

let root: string;
let api: FakeApi;
let client: Client;

const CONFIG = "receivers: {}\n";
const RULES = `
rules:
  - name: some out
    context: log
    quantifier: count
    condition: "true"
    count: { operator: gte, value: 1 }`;

function write(path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function input(path: string): TestFileInput {
  const absolutePath = join(root, path);
  return { path, absolutePath, source: readFileSync(absolutePath, "utf8"), baseFolder: join(absolutePath, "..") };
}

function single(name: string, extra = ""): string {
  return `config: ../config.yaml\nname: ${name}\nsignal: logs\npipeline: logs/in\nsample_text: '${name}-sample'\n${extra}${RULES}\n`;
}

function run(id: string, status: TestRun["status"], extra: Partial<TestRun> = {}): TestRun {
  return {
    id,
    status,
    success: status === "succeeded",
    signal: "logs",
    pipeline: "logs/in",
    durationMs: 10,
    collectorVersion: "0.147.0",
    distribution: "otelcol-contrib",
    validationResults: [{ id: "r1", position: 1, name: "some out", passed: status === "succeeded", error: null, advisory: null, detail: null }],
    mutations: null,
    compatibility: null,
    errorMessage: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    ...extra,
  };
}

/** Every queued run ends with `status`; each gets its own id, in order. */
function runsEnd(status: TestRun["status"] = "succeeded"): void {
  let next = 0;
  api.testRuns.queue.mockImplementation(async () => ({ id: `run-${++next}`, status: "queued" }));
  api.testRuns.get.mockImplementation(async (id: string) => run(id, status));
  api.testRuns.output.mockImplementation(async (id: string) => new TextEncoder().encode(`output of ${id}`));
}

function valid(): void {
  api.validation.validate.mockResolvedValue({ valid: true, errors: [], collectorVersion: "0.147.0" });
  api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 2, ottlVersion: null });
}

function check(paths: string[], options: Partial<CheckOptions> = {}): Promise<CheckReport> {
  return checkTestFiles(client, paths.map(input), { displayRoot: root, ...options });
}

function queuedSamples(): string[] {
  return api.testRuns.queue.mock.calls.map(([body]) => (body as { sample: string }).sample).sort();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "telflo-cli-check-"));
  api = fakeApi();
  let now = 0;
  const workflows = createWorkflows({
    api: api as unknown as TelfloApi,
    now: () => now,
    sleep: async (milliseconds) => {
      now += milliseconds;
    },
  });
  client = { server: "https://telflo.example", api: api as unknown as TelfloApi, workflows };
  write("c/config.yaml", CONFIG);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkTestFiles", () => {
  it("validates and lints a config once for two test files and runs every test", async () => {
    valid();
    runsEnd();
    write("c/tests/a.test.yaml", single("a"));
    write("c/tests/b.test.yaml", single("b"));
    const report = await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml"]);
    expect(api.validation.validate).toHaveBeenCalledTimes(1);
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: CONFIG });
    expect(api.ottl.lint).toHaveBeenCalledWith({ yaml: CONFIG });
    expect(queuedSamples()).toEqual(["a-sample", "b-sample"]);
    expect(api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ yaml: CONFIG, pipeline: "logs/in" });
    expect(report.configs).toEqual([
      {
        path: "c/config.yaml",
        validation: { outcome: "passed", collectorVersion: "0.147.0" },
        lint: { outcome: "passed", checked: 2, invalid: 0 },
        testFiles: ["c/tests/a.test.yaml", "c/tests/b.test.yaml"],
      },
    ]);
    expect(report.tests.map((test) => [test.file, test.name, test.outcome])).toEqual([
      ["c/tests/a.test.yaml", "a", "passed"],
      ["c/tests/b.test.yaml", "b", "passed"],
    ]);
    expect(exitCodeOf(report)).toBe(0);
  });

  it("names an unnamed single test after its file", async () => {
    valid();
    runsEnd();
    write("c/tests/drop-debug.test.yaml", single("x").replace("name: x\n", ""));
    const report = await check(["c/tests/drop-debug.test.yaml"]);
    expect(report.tests[0]?.name).toBe("drop-debug");
  });

  it("runs every test of a multi-test file", async () => {
    valid();
    runsEnd();
    write(
      "c/tests/m.test.yaml",
      `config: ../config.yaml\nsignal: logs\npipeline: logs/in\nsample_text: shared\ntests:\n  - name: one${RULES.replace(/\n/g, "\n    ")}\n  - name: two\n    sample_text: own${RULES.replace(/\n/g, "\n    ")}\n`,
    );
    const report = await check(["c/tests/m.test.yaml"]);
    expect(report.tests.map((test) => test.name)).toEqual(["one", "two"]);
    expect(queuedSamples()).toEqual(["own", "shared"]);
  });

  it("a validate-only file validates and lints without a run", async () => {
    valid();
    write("c/tests/v.test.yaml", "config: ../config.yaml\n");
    const report = await check(["c/tests/v.test.yaml"]);
    expect(api.validation.validate).toHaveBeenCalledTimes(1);
    expect(api.testRuns.queue).not.toHaveBeenCalled();
    expect(report.tests).toEqual([]);
    expect(exitCodeOf(report)).toBe(0);
  });

  it("an invalid config skips its tests", async () => {
    api.validation.validate.mockResolvedValue({ valid: false, errors: [{ message: "unknown receiver", componentPath: "receivers.x" }], collectorVersion: "0.147.0" });
    api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 0, ottlVersion: null });
    write("c/tests/a.test.yaml", single("a"));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.configs[0]?.validation).toMatchObject({ outcome: "failed", errors: [{ message: "unknown receiver", componentPath: "receivers.x" }] });
    expect(report.tests[0]).toMatchObject({ outcome: "skipped", message: "not run: the config is invalid" });
    expect(api.testRuns.queue).not.toHaveBeenCalled();
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a lint the YAML stops fails the config", async () => {
    api.validation.validate.mockResolvedValue({ valid: true, errors: [], collectorVersion: "0.147.0" });
    api.ottl.lint.mockRejectedValue(refusal(422, "configuration_invalid", "The YAML isn't valid."));
    runsEnd();
    write("c/tests/a.test.yaml", single("a"));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.configs[0]?.lint.outcome).toBe("failed");
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a missing config fails its test files", async () => {
    write("d/tests/a.test.yaml", single("a"));
    const report = await check(["d/tests/a.test.yaml"]);
    expect(report.fileErrors).toEqual([{ file: "d/tests/a.test.yaml", message: "config not found: d/config.yaml" }]);
    expect(api.validation.validate).not.toHaveBeenCalled();
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a test file without a config: line fails", async () => {
    write("c/tests/a.test.yaml", single("a").replace("config: ../config.yaml\n", ""));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.fileErrors).toEqual([{ file: "c/tests/a.test.yaml", message: "has no config: line (the collector config it tests)." }]);
  });

  it("a test file the client can't read fails with the field named", async () => {
    write("c/tests/a.test.yaml", "config: ../config.yaml\nsignal: logs\n");
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.fileErrors[0]?.message).toContain("rules is needed");
  });

  it("conflicting collector versions fail the config", async () => {
    write("c/tests/a.test.yaml", `collector_version: 0.140.0\n${single("a")}`);
    write("c/tests/b.test.yaml", `collector_version: 0.147.0\n${single("b")}`);
    const report = await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml"]);
    expect(report.configs[0]?.validation).toEqual({ outcome: "failed", message: "test files name different collector versions: 0.140.0, 0.147.0" });
    expect(report.configs[0]?.lint.outcome).toBe("skipped");
    expect(report.tests.map((test) => test.outcome)).toEqual(["skipped", "skipped"]);
    expect(api.validation.validate).not.toHaveBeenCalled();
  });

  it("--collector-version overrides the files' versions", async () => {
    valid();
    runsEnd();
    write("c/tests/a.test.yaml", `collector_version: 0.140.0\n${single("a")}`);
    write("c/tests/b.test.yaml", `collector_version: 0.147.0\n${single("b")}`);
    const report = await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml"], { collectorVersion: "0.150.0" });
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: CONFIG, collectorVersion: "0.150.0" });
    expect(api.testRuns.queue.mock.calls.every(([body]) => (body as { collectorVersion?: string }).collectorVersion === "0.150.0")).toBe(true);
    expect(exitCodeOf(report)).toBe(0);
  });

  it("sends the files' agreed collector version", async () => {
    valid();
    runsEnd();
    write("c/tests/a.test.yaml", `collector_version: 0.140.0\n${single("a")}`);
    write("c/tests/v.test.yaml", "config: ../config.yaml\ncollector_version: 0.140.0\n");
    await check(["c/tests/a.test.yaml", "c/tests/v.test.yaml"]);
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: CONFIG, collectorVersion: "0.140.0" });
    expect(api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ collectorVersion: "0.140.0" });
  });

  it("a test the API couldn't run is not checked", async () => {
    valid();
    runsEnd();
    const queue = api.testRuns.queue.getMockImplementation()!;
    api.testRuns.queue.mockImplementation(async (body: { sample: string }) => {
      if (body.sample === "a-sample") throw refusal(503, "testing_unavailable", "Testing is unavailable.");
      return queue(body);
    });
    write("c/tests/a.test.yaml", single("a"));
    write("c/tests/b.test.yaml", single("b"));
    const report = await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml"]);
    expect(report.tests.map((test) => [test.name, test.outcome])).toEqual([
      ["a", "not_checked"],
      ["b", "passed"],
    ]);
    expect(report.tests[0]?.message).toBe("Testing is unavailable.");
    expect(exitCodeOf(report)).toBe(1);
  });

  it("a validation the API couldn't make is not checked, and the tests still run", async () => {
    api.validation.validate.mockRejectedValue(refusal(503, "validation_unavailable", "Validation is unavailable."));
    api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 0, ottlVersion: null });
    runsEnd();
    write("c/tests/a.test.yaml", single("a"));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.configs[0]?.validation).toEqual({ outcome: "not_checked", message: "Validation is unavailable." });
    expect(report.tests[0]?.outcome).toBe("passed");
    expect(exitCodeOf(report)).toBe(1);
  });

  it("a rule the API refuses fails that test", async () => {
    valid();
    api.testRuns.queue.mockRejectedValue(
      refusal(400, "invalid_request", "The request is invalid.", { field: "rules.0.ottl.condition", issues: [{ path: ["rules", 0, "ottl", "condition"], message: "bad" }] }),
    );
    write("c/tests/a.test.yaml", single("a"));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.tests[0]?.outcome).toBe("failed");
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a run whose rules fail, or that fails, fails its test", async () => {
    valid();
    runsEnd("validation_failed");
    write("c/tests/a.test.yaml", single("a"));
    const report = await check(["c/tests/a.test.yaml"]);
    expect(report.tests[0]).toMatchObject({ outcome: "failed", status: "validation_failed", runId: "run-1" });
    expect(report.tests[0]?.results?.[0]?.name).toBe("some out");
  });

  it("a 401 ends the run", async () => {
    api.validation.validate.mockRejectedValue(refusal(401, "unauthorized", "The token isn't valid."));
    write("c/tests/a.test.yaml", single("a"));
    await expect(check(["c/tests/a.test.yaml"])).rejects.toBeInstanceOf(TelfloApiError);
  });

  it("the filter keeps matching tests only, ignoring case", async () => {
    valid();
    runsEnd();
    write("c/tests/a.test.yaml", single("Emails masked"));
    write("c/tests/b.test.yaml", single("debug dropped"));
    write("c/tests/v.test.yaml", "config: ../config.yaml\n");
    const report = await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml", "c/tests/v.test.yaml"], { filter: "EMAIL" });
    expect(report.tests.map((test) => test.name)).toEqual(["Emails masked"]);
    expect(report.configs[0]?.testFiles).toEqual(["c/tests/a.test.yaml"]);
  });

  it("writes each test's output to the folder", async () => {
    valid();
    runsEnd();
    write("c/tests/a.test.yaml", single("Emails Are Masked!"));
    write("c/tests/b.test.yaml", single("b"));
    const folder = join(root, "out");
    await check(["c/tests/a.test.yaml", "c/tests/b.test.yaml"], { outputFolder: folder });
    expect(readdirSync(folder).sort()).toEqual(["a--emails-are-masked.txt", "b--b.txt"]);
    expect(readFileSync(join(folder, "b--b.txt"), "utf8")).toMatch(/^output of run-\d$/);
  });
});

describe("exitCodeOf", () => {
  const passed = { file: "f", name: "t", outcome: "passed" as const };
  it("1 over 4 over 0", () => {
    expect(exitCodeOf({ configs: [], tests: [passed], fileErrors: [] })).toBe(0);
    expect(exitCodeOf({ configs: [], tests: [passed, { ...passed, outcome: "failed" }], fileErrors: [] })).toBe(4);
    expect(exitCodeOf({ configs: [], tests: [{ ...passed, outcome: "failed" }], fileErrors: [{ file: "x", message: "m" }] })).toBe(4);
    expect(exitCodeOf({ configs: [], tests: [{ ...passed, outcome: "failed" }, { ...passed, outcome: "not_checked" }], fileErrors: [] })).toBe(1);
  });
});
