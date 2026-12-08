import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkflows, TelfloApiError, type TelfloApi, type TestRun } from "@telflo/client";
import { fakeApi, refusal, type FakeApi } from "../../tests/fake-api.js";
import type { Client } from "../client.js";
import {
  checkConfigs,
  configsOfTestFiles,
  exitCodeOf,
  TEST_FILE_COLLECTOR_MESSAGE,
  type CheckOptions,
  type CheckReport,
  type ConfigInput,
  type TestFileInput,
} from "./check.js";

/*
 * The runner against a fake TelfloApi, the client's runTests and waitForRun
 * over it on an instant clock, on configs in the layout
 * (configs/<name>/{config.yaml, telflo.json, tests/*.test.yaml}).
 */

let root: string;
let api: FakeApi;
let client: Client;

const CONFIG = "receivers: {}\n";
const STANDARD = JSON.stringify({ format: 1, collectorVersion: "0.140.0", configurationId: "" });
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

function testInput(path: string): TestFileInput {
  const absolutePath = join(root, path);
  return { path, absolutePath, source: readFileSync(absolutePath, "utf8"), baseFolder: join(absolutePath, "..") };
}

/** A config folder of the layout, its test files named. */
function config(folder: string, testFiles: string[] = []): ConfigInput {
  return { folder: join(root, folder), testFiles: testFiles.map(testInput) };
}

function single(name: string, extra = ""): string {
  return `name: ${name}\nsignal: logs\npipeline: logs/in\nsample_text: '${name}-sample'\n${extra}${RULES}\n`;
}

function run(id: string, status: TestRun["status"], extra: Partial<TestRun> = {}): TestRun {
  return {
    id,
    status,
    success: status === "succeeded",
    signal: "logs",
    pipeline: "logs/in",
    durationMs: 10,
    collectorVersion: "0.140.0",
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
  api.validation.validate.mockResolvedValue({ valid: true, errors: [], collectorVersion: "0.140.0" });
  api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 2, ottlVersion: null });
}

function check(configs: ConfigInput[], options: Partial<CheckOptions> = {}): Promise<CheckReport> {
  return checkConfigs(client, configs, { displayRoot: root, ...options });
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
  write("configs/c/config.yaml", CONFIG);
  write("configs/c/telflo.json", STANDARD);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkConfigs", () => {
  it("validates and lints a config once and runs every test of its test files", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/a.test.yaml", single("a"));
    write("configs/c/tests/b.test.yaml", single("b"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"])]);
    expect(api.validation.validate).toHaveBeenCalledTimes(1);
    expect(api.ottl.lint).toHaveBeenCalledWith({ yaml: CONFIG });
    expect(queuedSamples()).toEqual(["a-sample", "b-sample"]);
    expect(api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ yaml: CONFIG, pipeline: "logs/in" });
    expect(report.configs).toEqual([
      {
        path: "configs/c/config.yaml",
        validation: { outcome: "passed", collectorVersion: "0.140.0" },
        lint: { outcome: "passed", checked: 2, invalid: 0 },
        testFiles: ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"],
      },
    ]);
    expect(report.tests.map((test) => [test.file, test.name, test.outcome])).toEqual([
      ["configs/c/tests/a.test.yaml", "a", "passed"],
      ["configs/c/tests/b.test.yaml", "b", "passed"],
    ]);
    expect(exitCodeOf(report)).toBe(0);
  });

  it("takes the collector version and distribution from telflo.json", async () => {
    valid();
    runsEnd();
    write("configs/c/telflo.json", JSON.stringify({ format: 1, collectorVersion: "0.140.0", distribution: "otelcol-contrib" }));
    write("configs/c/tests/a.test.yaml", single("a"));
    await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: CONFIG, collectorVersion: "0.140.0", distribution: "otelcol-contrib" });
    expect(api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ collectorVersion: "0.140.0", distribution: "otelcol-contrib" });
  });

  it("--collector-version overrides telflo.json's", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/a.test.yaml", single("a"));
    await check([config("configs/c", ["configs/c/tests/a.test.yaml"])], { collectorVersion: "0.150.0" });
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: CONFIG, collectorVersion: "0.150.0" });
    expect(api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ collectorVersion: "0.150.0" });
  });

  it("a config without tests is validated and linted", async () => {
    valid();
    const report = await check([config("configs/c")]);
    expect(api.validation.validate).toHaveBeenCalledTimes(1);
    expect(api.ottl.lint).toHaveBeenCalledTimes(1);
    expect(api.testRuns.queue).not.toHaveBeenCalled();
    expect(report.configs[0]?.testFiles).toEqual([]);
    expect(exitCodeOf(report)).toBe(0);
  });

  it("names an unnamed single test after its file", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/drop-debug.test.yaml", single("x").replace("name: x\n", ""));
    const report = await check([config("configs/c", ["configs/c/tests/drop-debug.test.yaml"])]);
    expect(report.tests[0]?.name).toBe("drop-debug");
  });

  it("runs every test of a multi-test file", async () => {
    valid();
    runsEnd();
    write(
      "configs/c/tests/m.test.yaml",
      `signal: logs\npipeline: logs/in\nsample_text: shared\ntests:\n  - name: one${RULES.replace(/\n/g, "\n    ")}\n  - name: two\n    sample_text: own${RULES.replace(/\n/g, "\n    ")}\n`,
    );
    const report = await check([config("configs/c", ["configs/c/tests/m.test.yaml"])]);
    expect(report.tests.map((test) => test.name)).toEqual(["one", "two"]);
    expect(queuedSamples()).toEqual(["own", "shared"]);
  });

  it("a config without telflo.json fails and skips its tests", async () => {
    write("configs/d/config.yaml", CONFIG);
    write("configs/d/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/d", ["configs/d/tests/a.test.yaml"])]);
    expect(report.configs[0]).toMatchObject({ path: "configs/d/config.yaml", validation: { outcome: "failed", message: "telflo.json not found: configs/d/telflo.json" }, lint: { outcome: "skipped" } });
    expect(report.tests[0]).toMatchObject({ outcome: "skipped", message: "not run: telflo.json is missing or invalid" });
    expect(api.validation.validate).not.toHaveBeenCalled();
    expect(exitCodeOf(report)).toBe(4);
  });

  it("an invalid telflo.json fails the config with the field named", async () => {
    write("configs/c/telflo.json", JSON.stringify({ format: 1, collectorVersion: "0.140.0", configurationId: "prod" }));
    const report = await check([config("configs/c")]);
    expect(report.configs[0]?.validation.outcome).toBe("failed");
    expect(report.configs[0]?.validation.message).toMatch(/^telflo\.json: configurationId isn't a configuration id/);
  });

  it("a test file's collector_version is refused", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/a.test.yaml", `collector_version: 0.1.0\n${single("a")}`);
    write("configs/c/tests/b.test.yaml", single("b"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"])]);
    expect(report.fileErrors).toEqual([{ file: "configs/c/tests/a.test.yaml", message: TEST_FILE_COLLECTOR_MESSAGE }]);
    expect(report.tests.map((test) => test.name)).toEqual(["b"]);
    expect(exitCodeOf(report)).toBe(4);
  });

  it("an invalid config skips its tests", async () => {
    api.validation.validate.mockResolvedValue({ valid: false, errors: [{ message: "unknown receiver", componentPath: "receivers.x" }], collectorVersion: "0.140.0" });
    api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 0, ottlVersion: null });
    write("configs/c/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(report.configs[0]?.validation).toMatchObject({ outcome: "failed", errors: [{ message: "unknown receiver", componentPath: "receivers.x" }] });
    expect(report.tests[0]).toMatchObject({ outcome: "skipped", message: "not run: the config is invalid" });
    expect(api.testRuns.queue).not.toHaveBeenCalled();
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a lint the YAML stops fails the config", async () => {
    api.validation.validate.mockResolvedValue({ valid: true, errors: [], collectorVersion: "0.140.0" });
    api.ottl.lint.mockRejectedValue(refusal(422, "configuration_invalid", "The YAML isn't valid."));
    const report = await check([config("configs/c")]);
    expect(report.configs[0]?.lint.outcome).toBe("failed");
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a missing config fails its test files", async () => {
    write("configs/d/telflo.json", STANDARD);
    write("configs/d/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/d", ["configs/d/tests/a.test.yaml"])]);
    expect(report.fileErrors).toEqual([{ file: "configs/d/tests/a.test.yaml", message: "config not found: configs/d/config.yaml" }]);
    expect(api.validation.validate).not.toHaveBeenCalled();
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a missing config without test files fails on its own", async () => {
    write("configs/d/telflo.json", STANDARD);
    const report = await check([config("configs/d")]);
    expect(report.fileErrors).toEqual([{ file: "configs/d/config.yaml", message: "config not found: configs/d/config.yaml" }]);
  });

  it("a test file the client can't read fails with the field named", async () => {
    valid();
    write("configs/c/tests/a.test.yaml", "signal: logs\n");
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(report.fileErrors[0]?.message).toContain("rules is needed");
  });

  it("a test the API couldn't run is not checked", async () => {
    valid();
    runsEnd();
    const queue = api.testRuns.queue.getMockImplementation()!;
    api.testRuns.queue.mockImplementation(async (body: { sample: string }) => {
      if (body.sample === "a-sample") throw refusal(503, "testing_unavailable", "Testing is unavailable.");
      return queue(body);
    });
    write("configs/c/tests/a.test.yaml", single("a"));
    write("configs/c/tests/b.test.yaml", single("b"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"])]);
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
    write("configs/c/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(report.configs[0]?.validation).toEqual({ outcome: "not_checked", message: "Validation is unavailable." });
    expect(report.tests[0]?.outcome).toBe("passed");
    expect(exitCodeOf(report)).toBe(1);
  });

  it("a rule the API refuses fails that test", async () => {
    valid();
    api.testRuns.queue.mockRejectedValue(
      refusal(400, "invalid_request", "The request is invalid.", { field: "rules.0.ottl.condition", issues: [{ path: ["rules", 0, "ottl", "condition"], message: "bad" }] }),
    );
    write("configs/c/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(report.tests[0]?.outcome).toBe("failed");
    expect(exitCodeOf(report)).toBe(4);
  });

  it("a run whose rules fail fails its test", async () => {
    valid();
    runsEnd("validation_failed");
    write("configs/c/tests/a.test.yaml", single("a"));
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml"])]);
    expect(report.tests[0]).toMatchObject({ outcome: "failed", status: "validation_failed", runId: "run-1" });
    expect(report.tests[0]?.results?.[0]?.name).toBe("some out");
  });

  it("a 401 ends the run", async () => {
    api.validation.validate.mockRejectedValue(refusal(401, "unauthorized", "The token isn't valid."));
    await expect(check([config("configs/c")])).rejects.toBeInstanceOf(TelfloApiError);
  });

  it("the filter keeps matching tests only, ignoring case, and drops configs left with none", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/a.test.yaml", single("Emails masked"));
    write("configs/c/tests/b.test.yaml", single("debug dropped"));
    write("configs/e/config.yaml", CONFIG);
    write("configs/e/telflo.json", STANDARD);
    const report = await check([config("configs/c", ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"]), config("configs/e")], { filter: "EMAIL" });
    expect(report.tests.map((test) => test.name)).toEqual(["Emails masked"]);
    expect(report.configs.map((each) => [each.path, each.testFiles])).toEqual([["configs/c/config.yaml", ["configs/c/tests/a.test.yaml"]]]);
  });

  it("writes each test's output to the folder", async () => {
    valid();
    runsEnd();
    write("configs/c/tests/a.test.yaml", single("Emails Are Masked!"));
    write("configs/c/tests/b.test.yaml", single("b"));
    const folder = join(root, "out");
    await check([config("configs/c", ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"])], { outputFolder: folder });
    expect(readdirSync(folder).sort()).toEqual(["a--emails-are-masked.txt", "b--b.txt"]);
    expect(readFileSync(join(folder, "b--b.txt"), "utf8")).toMatch(/^output of run-\d$/);
  });
});

describe("configsOfTestFiles", () => {
  it("groups test files by the folder above their own", () => {
    write("configs/c/tests/a.test.yaml", single("a"));
    write("configs/c/tests/b.test.yaml", single("b"));
    write("configs/e/tests/c.test.yaml", single("c"));
    const configs = configsOfTestFiles(["configs/c/tests/a.test.yaml", "configs/e/tests/c.test.yaml", "configs/c/tests/b.test.yaml"].map(testInput));
    expect(configs.map((each) => [each.folder, each.testFiles.map((file) => file.path)])).toEqual([
      [join(root, "configs/c"), ["configs/c/tests/a.test.yaml", "configs/c/tests/b.test.yaml"]],
      [join(root, "configs/e"), ["configs/e/tests/c.test.yaml"]],
    ]);
  });

  it("a named test file outside configs/ still looks one folder up", async () => {
    write("loose/tests/x.test.yaml", single("x"));
    const report = await check(configsOfTestFiles([testInput("loose/tests/x.test.yaml")]));
    expect(report.fileErrors).toEqual([{ file: "loose/tests/x.test.yaml", message: "config not found: loose/config.yaml" }]);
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
