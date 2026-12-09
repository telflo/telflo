import { describe, expect, it } from "vitest";
import type { TestRun } from "@telflo/client";
import { call, connect, fakeApi, readySession, refusal, type FakeApi } from "../../tests/support.js";
import {
  NEED_A_TARGET_MESSAGE,
  SAMPLE_TEXT_ONLY_MESSAGE,
  SAVE_NEEDS_VERSION_MESSAGE,
  SAVED_RULES_NEED_VERSION_MESSAGE,
  YAML_OR_EXPRESSIONS_MESSAGE,
} from "./checks.js";

/* validate_configuration, lint_ottl, run_test and get_test_run against a fake TelfloApi; the run's waits never wait. */

const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";
const RUN = "5e3b1c2d-4a5f-4b6c-8d7e-9f0a1b2c3d4e";
const YAML = "receivers:\n  otlp: {}\n";
const SPEC = `
signal: logs
pipeline: logs/in
sample_text: '{"resourceLogs":[]}'
rules:
  - name: total
    context: log
    quantifier: count
    condition: "true"
    count: { operator: gte, value: 1 }
  - context: log
    quantifier: any
    condition: body != nil
`;

function run(status: TestRun["status"], validationResults: TestRun["validationResults"] = null): TestRun {
  return {
    id: RUN,
    status,
    success: status === "succeeded",
    signal: "logs",
    pipeline: "logs/in",
    durationMs: 10,
    collectorVersion: "0.147.0",
    distribution: "otelcol-contrib",
    validationResults,
    mutations: null,
    compatibility: null,
    errorMessage: null,
    createdAt: "2026-10-26T00:00:00.000Z",
  };
}

const RESULTS = [
  { id: "a1", position: 1, name: "total", passed: true, error: null, advisory: null, detail: null },
  { id: "a2", position: 2, name: "", passed: false, error: null, advisory: null, detail: null },
];

function runs(api: FakeApi, polls: TestRun[]): void {
  let poll = 0;
  api.testRuns.queue.mockResolvedValue({ id: RUN, status: "queued" });
  api.testRuns.get.mockImplementation(async () => polls[Math.min(poll++, polls.length - 1)]!);
}

describe("validate_configuration", () => {
  it("validates on the configuration's pin, the explicit fields winning; an invalid YAML is a result", async () => {
    const api = fakeApi();
    api.configurations.listVersions.mockResolvedValue({ items: [{ versionNumber: 3, distribution: "otelcol-k8s", collectorVersion: "0.140.0" }], nextCursor: null } as never);
    api.validation.validate.mockResolvedValue({ valid: false, collectorVersion: "0.147.0", errors: [{ message: "bad", componentPath: null }] });
    const answer = await call(await connect(readySession(api)), "validate_configuration", { yaml: YAML, configuration_id: ID, collector_version: "0.147.0" });
    expect(api.validation.validate).toHaveBeenCalledWith({ yaml: YAML, distribution: "otelcol-k8s", collectorVersion: "0.147.0" });
    expect(answer).toMatchObject({ isError: false, structured: { valid: false, pinnedFrom: { configurationId: ID, versionNumber: 3 } } });
  });

  it("answers a collector the catalog doesn't offer, and a 503, as tool errors", async () => {
    const api = fakeApi();
    const client = await connect(readySession(api));
    api.validation.validate.mockRejectedValue(refusal(400, "collector_version_unknown", "No such version."));
    expect(await call(client, "validate_configuration", { yaml: YAML, collector_version: "0.0.1" })).toMatchObject({ isError: true, structured: { error: { code: "collector_version_unknown" } } });
    api.validation.validate.mockRejectedValue(refusal(503, "validation_unavailable", "Validation is unavailable right now."));
    expect(await call(client, "validate_configuration", { yaml: YAML })).toMatchObject({ isError: true, structured: { error: { status: 503 } } });
  });
});

describe("lint_ottl", () => {
  it("lints a YAML, or expressions of a kind against a context; needs one of the two", async () => {
    const api = fakeApi();
    const verdict = { valid: true, ottlVersion: "v0.147.0", checked: 1, items: [], skipped: [] };
    api.ottl.lint.mockResolvedValue(verdict as never);
    const client = await connect(readySession(api));
    expect((await call(client, "lint_ottl", { yaml: YAML })).structured).toEqual(verdict);
    expect(api.ottl.lint).toHaveBeenLastCalledWith({ yaml: YAML });
    await call(client, "lint_ottl", { context: "log", kind: "statement", expressions: ["set(x, 1)"] });
    expect(api.ottl.lint).toHaveBeenLastCalledWith({ context: "log", statements: ["set(x, 1)"] });
    await call(client, "lint_ottl", { context: "span", expressions: ["name == \"x\""] });
    expect(api.ottl.lint).toHaveBeenLastCalledWith({ context: "span", conditions: ['name == "x"'] });
    for (const args of [{}, { yaml: YAML, context: "log", expressions: ["true"] }, { context: "log" }]) {
      expect(await call(client, "lint_ottl", args)).toMatchObject({ isError: true, structured: { error: { message: YAML_OR_EXPRESSIONS_MESSAGE } } });
    }
  });

  it("answers a YAML that doesn't parse as a result with its errors, nothing linted", async () => {
    const api = fakeApi();
    const errors = [{ message: "mapping values are not allowed here", componentPath: null }];
    api.ottl.lint.mockRejectedValue(refusal(422, "configuration_invalid", "The configuration isn't valid.", { errors }));
    expect((await call(await connect(readySession(api)), "lint_ottl", { yaml: "a: b: c" })).structured).toMatchObject({ valid: false, checked: 0, yamlErrors: errors });
  });
});

describe("run_test", () => {
  it("runs a spec on a YAML, waits for it, and names its results (an unnamed rule is rule N)", async () => {
    const api = fakeApi();
    runs(api, [run("queued"), run("succeeded", RESULTS)]);
    const answer = await call(await connect(readySession(api)), "run_test", { spec: SPEC, yaml: YAML });
    expect(api.testRuns.queue).toHaveBeenCalledWith(expect.objectContaining({ yaml: YAML, signal: "logs", pipeline: "logs/in", sample: '{"resourceLogs":[]}' }));
    expect(answer.structured).toMatchObject({ runId: RUN, ended: true, status: "succeeded", rules: "inline", rulesIgnored: 0, source: { kind: "yaml" } });
    expect((answer.structured?.run as TestRun).validationResults?.map((result) => result.name)).toEqual(["total", "rule 2"]);
  });

  it("saves the spec's rules to a stored version first with rules save, and runs the saved ones with saved", async () => {
    const api = fakeApi();
    runs(api, [run("succeeded", RESULTS)]);
    api.validationPipelines.replaceRules.mockResolvedValue({ id: "p", pipeline: "logs/in", rulesReplaced: 2, rulesKept: 0, created: true, rules: [] } as never);
    const client = await connect(readySession(api));
    const saved = await call(client, "run_test", { spec: SPEC, configuration_id: ID, version: 3, rules: "save" });
    expect(api.validationPipelines.replaceRules).toHaveBeenCalledWith(ID, 3, "logs/in", expect.objectContaining({ signal: "logs" }));
    expect(saved.structured).toMatchObject({ rules: "save", saved: { id: "p" }, source: { kind: "version", configurationId: ID, versionNumber: 3, chosen: "given" } });
    const runSaved = await call(client, "run_test", { spec: SPEC, configuration_id: ID, version: 3, rules: "saved" });
    expect(runSaved.structured).toMatchObject({ rules: "saved", rulesIgnored: 2 });
  });

  it("answers a run still going after wait_seconds with ended false and its last status, to poll with get_test_run", async () => {
    const api = fakeApi();
    runs(api, [run("running")]);
    const client = await connect(readySession(api));
    expect((await call(client, "run_test", { spec: SPEC, yaml: YAML, wait_seconds: 3 })).structured).toMatchObject({ runId: RUN, ended: false, status: "running" });
    api.testRuns.get.mockResolvedValue(run("validation_failed", RESULTS));
    const polled = await call(client, "get_test_run", { run_id: RUN });
    expect(polled.structured).toMatchObject({ id: RUN, status: "validation_failed" });
    expect((polled.structured as unknown as TestRun).validationResults?.[1]?.name).toBe("rule 2");
  });

  it("refuses a run with no target, saved rules on a YAML, and a spec that names a sample file, before any call", async () => {
    const api = fakeApi();
    const client = await connect(readySession(api));
    expect((await call(client, "run_test", { spec: SPEC })).structured).toMatchObject({ error: { message: NEED_A_TARGET_MESSAGE } });
    expect((await call(client, "run_test", { spec: SPEC, yaml: YAML, rules: "saved" })).structured).toMatchObject({ error: { message: SAVED_RULES_NEED_VERSION_MESSAGE } });
    const unnamed = await call(client, "run_test", { spec: SPEC, configuration_id: ID, rules: "save" });
    expect(unnamed).toMatchObject({ isError: true, structured: { error: { message: SAVE_NEEDS_VERSION_MESSAGE, code: "invalid_argument" } } });
    expect(api.validationPipelines.replaceRules).not.toHaveBeenCalled();
    const fileSpec = SPEC.replace(`sample_text: '{"resourceLogs":[]}'`, "sample: sample.json");
    expect((await call(client, "run_test", { spec: fileSpec, yaml: YAML })).structured).toMatchObject({ error: { message: `test spec: ${SAMPLE_TEXT_ONLY_MESSAGE}`, code: "invalid_test_spec" } });
    expect(api.testRuns.queue).not.toHaveBeenCalled();
  });

  it("names a rule the API refuses by its place in the spec", async () => {
    const api = fakeApi();
    api.testRuns.queue.mockRejectedValue(
      refusal(400, "validation_rule_invalid", "A rule is not valid.", { ruleIndex: 1, problems: [{ field: "ottl.condition", message: "syntax error near x" }] }),
    );
    const answer = await call(await connect(readySession(api)), "run_test", { spec: SPEC, yaml: YAML });
    expect(answer.structured).toMatchObject({ error: { code: "validation_rule_invalid", status: 400 } });
    expect(answer.text).toContain("rules[1]");
    expect(answer.text.includes("syntax error near x")).toBe(false);
  });
});
