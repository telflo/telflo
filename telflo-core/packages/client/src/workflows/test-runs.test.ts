import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { TelfloApiError, TelfloArgumentError } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import type { TestSpec } from "../spec/test-spec.js";
import { RunTimedOut } from "./errors.js";
import {
  DEFAULT_TEST_RUN_DURATION_SECONDS,
  SAVE_NEEDS_VERSION_NUMBER_MESSAGE,
  SAVED_RULES_NEED_VERSION_MESSAGE,
  type RunTestsInput,
} from "./test-runs.js";
import { createWorkflows } from "./workflows.js";

/*
 * runTests and waitForRun over a mock TelfloApi, a fake sleep and a fake
 * clock: the phase 6 table's rows, tagged; the old CLI's resolveTestTarget,
 * buildTestRunBody and waitForTestRun tests, ported where the behavior stays.
 */

const CONFIG = "1d6f1c7e-2b9a-4a35-9c55-0e3f6f8f2a11";
const RUN = "33333333-3333-4333-8333-333333333333";
const YAML = "receivers: {}\n";

const RULE = { kind: "ottl", target: "output", name: "has a body", ottl: { context: "log", quantifier: "any", condition: "body != nil" } } as TestSpec["rules"][number];

const spec = (overrides: Partial<TestSpec> = {}): TestSpec => ({ signal: "logs", pipeline: "logs/app", sample: "{}", rules: [RULE], ...overrides });

const summary = (versionNumber: number, collectorVersion: string, distribution = "otelcol-contrib") => ({
  id: `version-${versionNumber}`,
  versionNumber,
  status: "draft" as const,
  label: null,
  distribution,
  collectorVersion,
  createdAt: "2026-12-05T00:00:00.000Z",
  publishedAt: null,
});

const runOf = (status: string, overrides: Record<string, unknown> = {}) => ({ id: RUN, status, validationResults: null, ...overrides });

/** The operations the workflows call, each a mock; anything else is absent, so a stray call fails. */
function mockApi(statuses: string[] = ["succeeded"]) {
  const calls: string[] = [];
  const configurations = {
    get: vi.fn(async () => (calls.push("get"), { id: CONFIG, latestVersionNumber: 4, latestPublishedVersionNumber: 2 })),
    listVersions: vi.fn(async () => (calls.push("listVersions"), { items: [summary(4, "0.130.0"), summary(3, "0.120.0")], nextCursor: null })),
  };
  const validationPipelines = {
    replaceRules: vi.fn(async () => (calls.push("replaceRules"), { id: "pipeline-1", pipeline: "logs/app", created: false, rulesReplaced: 2, rulesKept: 1 })),
  };
  let poll = 0;
  const testRuns = {
    queue: vi.fn(async () => (calls.push("queue"), { id: RUN, status: "queued" })),
    get: vi.fn(async () => (calls.push("get run"), runOf(statuses[Math.min(poll++, statuses.length - 1)]!))),
  };
  // A clock that moves only when the workflow sleeps.
  let clock = 0;
  const sleep = vi.fn(async (milliseconds: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    clock += milliseconds;
  });
  const now = () => clock;
  const api = { configurations, validationPipelines, testRuns } as unknown as TelfloApi;
  return { calls, configurations, validationPipelines, testRuns, sleep, workflows: createWorkflows({ api, sleep, now }) };
}

const bodyOf = (testRuns: ReturnType<typeof mockApi>["testRuns"]) => (testRuns.queue.mock.calls[0] as unknown[])[0];

describe("runTests: what runs, on which collector", () => {
  it("[6.5] [6.6] [6.12] a text alone: no read, the spec's run and rules, the spec's collector, the text", async () => {
    const { workflows, calls, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec({ durationSeconds: 9, collectorVersion: "0.110.0" }), source: { yaml: YAML } });
    expect(calls).toEqual(["queue"]);
    expect(bodyOf(testRuns)).toEqual({
      sample: "{}",
      signal: "logs",
      pipeline: "logs/app",
      durationSeconds: 9,
      rules: [RULE],
      collectorVersion: "0.110.0",
      yaml: YAML,
    });
    expect(started).toEqual({
      runId: RUN,
      source: { kind: "yaml" },
      collector: { collectorVersion: "0.110.0" },
      rules: "inline",
      rulesIgnored: 0,
      waitTimeoutMs: (9 + 120) * 1000,
    });
  });

  it("[6.12] [6.14] no duration in the spec: none sent (the API's 5 s), and the wait is 5 s and 120 s", async () => {
    const { workflows, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec(), source: { yaml: YAML } });
    expect(bodyOf(testRuns)).not.toHaveProperty("durationSeconds");
    expect(bodyOf(testRuns)).not.toHaveProperty("collectorVersion");
    expect(bodyOf(testRuns)).not.toHaveProperty("distribution");
    expect(started.waitTimeoutMs).toBe(125_000);
  });

  it("[6.6] [6.8] a text with a configuration: its latest's pin fills what the caller leaves unset, over the spec's", async () => {
    const { workflows, calls, testRuns } = mockApi();
    const started = await workflows.runTests({
      spec: spec({ collectorVersion: "0.100.0", distribution: "spec-distribution" }),
      source: { yaml: YAML, configurationId: CONFIG },
      collector: { distribution: "given-distribution" },
    });
    expect(calls).toEqual(["listVersions", "queue"]);
    expect(bodyOf(testRuns)).toMatchObject({ collectorVersion: "0.130.0", distribution: "given-distribution", yaml: YAML });
    expect(bodyOf(testRuns)).not.toHaveProperty("configurationId");
    expect(started.collector).toEqual({
      collectorVersion: "0.130.0",
      distribution: "given-distribution",
      pinnedFrom: { configurationId: CONFIG, versionNumber: 4, chosen: "latest" },
    });
  });

  it("[6.6] a text with a configuration and a version: that version's pin", async () => {
    const { workflows, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec(), source: { yaml: YAML, configurationId: CONFIG, version: 3 } });
    expect(bodyOf(testRuns)).toMatchObject({ collectorVersion: "0.120.0", distribution: "otelcol-contrib" });
    expect(started.collector.pinnedFrom).toEqual({ configurationId: CONFIG, versionNumber: 3, chosen: "given" });
  });

  it("[6.7] [6.8] a configuration alone: its latest version, no pin read; the spec's collector still sent", async () => {
    const { workflows, calls, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec({ collectorVersion: "0.100.0" }), source: { configurationId: CONFIG } });
    expect(calls).toEqual(["get", "queue"]);
    expect(bodyOf(testRuns)).toMatchObject({ configurationId: CONFIG, versionNumber: 4, collectorVersion: "0.100.0", rules: [RULE] });
    expect(bodyOf(testRuns)).not.toHaveProperty("yaml");
    expect(started.source).toEqual({ kind: "version", configurationId: CONFIG, versionNumber: 4, chosen: "latest" });
  });

  it("[6.7] a version given: no read at all", async () => {
    const { workflows, calls } = mockApi();
    const started = await workflows.runTests({ spec: spec(), source: { configurationId: CONFIG, version: 2 } });
    expect(calls).toEqual(["queue"]);
    expect(started.source).toEqual({ kind: "version", configurationId: CONFIG, versionNumber: 2, chosen: "given" });
  });
});

describe("runTests: the rules", () => {
  it("[6.10] [6.13] save: the spec's rules replace the version's API-owned ones for its pipeline, then the saved rules run", async () => {
    const { workflows, calls, validationPipelines, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec(), source: { configurationId: CONFIG, version: 2 }, rules: "save" });
    expect(calls).toEqual(["replaceRules", "queue"]);
    expect(validationPipelines.replaceRules).toHaveBeenCalledWith(CONFIG, 2, "logs/app", { signal: "logs", rules: [RULE] });
    expect(bodyOf(testRuns)).toMatchObject({ useSavedRules: true, configurationId: CONFIG, versionNumber: 2 });
    expect(bodyOf(testRuns)).not.toHaveProperty("rules");
    expect(started).toMatchObject({ rules: "save", rulesIgnored: 0, saved: { rulesReplaced: 2, rulesKept: 1 } });
  });

  it("[6.11] saved: the version's saved rules as they are, no pipeline read; the spec's rules counted, not sent", async () => {
    const { workflows, calls, testRuns } = mockApi();
    const started = await workflows.runTests({ spec: spec({ rules: [RULE, RULE] }), source: { configurationId: CONFIG, version: 2 }, rules: "saved" });
    expect(calls).toEqual(["queue"]);
    expect(bodyOf(testRuns)).toMatchObject({ useSavedRules: true });
    expect(bodyOf(testRuns)).not.toHaveProperty("rules");
    expect(started).toMatchObject({ rules: "saved", rulesIgnored: 2 });
    expect(started).not.toHaveProperty("saved");
  });

  it("[6.9] save or saved with a text: a TypeError before any call", async () => {
    for (const rules of ["save", "saved"] as const) {
      const { workflows, calls } = mockApi();
      const input = { spec: spec(), source: { yaml: YAML, configurationId: CONFIG }, rules } as unknown as RunTestsInput;
      await expect(workflows.runTests(input)).rejects.toThrow(new TypeError(SAVED_RULES_NEED_VERSION_MESSAGE));
      expect(calls).toEqual([]);
    }
  });

  it("[12.3] saveRules: one PUT of the spec's signal and rules on its pipeline, nothing run; no version is refused", async () => {
    const { workflows, validationPipelines, calls } = mockApi();
    const saved = await workflows.saveRules({ configurationId: CONFIG, version: 2, spec: spec() });
    expect(validationPipelines.replaceRules).toHaveBeenCalledWith(CONFIG, 2, "logs/app", { signal: "logs", rules: [RULE] });
    expect(saved).toMatchObject({ rulesReplaced: 2, rulesKept: 1 });
    expect(calls).toEqual(["replaceRules"]);
    const unnamed = { configurationId: CONFIG, spec: spec() } as unknown as Parameters<typeof workflows.saveRules>[0];
    await expect(workflows.saveRules(unnamed)).rejects.toThrow(new TelfloArgumentError(SAVE_NEEDS_VERSION_NUMBER_MESSAGE));
    expect(calls).toEqual(["replaceRules"]);
  });

  it("[11.1] save with no version: a TelfloArgumentError before any call; saved and inline keep the latest", async () => {
    const { workflows, calls } = mockApi();
    const refused = workflows.runTests({ spec: spec(), source: { configurationId: CONFIG }, rules: "save" });
    await expect(refused).rejects.toBeInstanceOf(TelfloArgumentError);
    await expect(refused).rejects.toThrow(SAVE_NEEDS_VERSION_NUMBER_MESSAGE);
    expect(calls).toEqual([]);
  });

  it("[6.19] the API's refusals pass through: the save's stops the run", async () => {
    const { workflows, validationPipelines, testRuns } = mockApi();
    const refusal = new TelfloApiError(400, "validation_rule_invalid", "m", { ruleIndex: 0 });
    validationPipelines.replaceRules.mockRejectedValueOnce(refusal);
    await expect(workflows.runTests({ spec: spec(), source: { configurationId: CONFIG, version: 1 }, rules: "save" })).rejects.toBe(refusal);
    expect(testRuns.queue).not.toHaveBeenCalled();
    const full = new TelfloApiError(429, "test_run_queue_full", "m");
    testRuns.queue.mockRejectedValueOnce(full);
    await expect(workflows.runTests({ spec: spec(), source: { yaml: YAML } })).rejects.toBe(full);
  });
});

describe("waitForRun", () => {
  it("[6.15] polls until an ended status, the first at once and then a second apart; answers the run", async () => {
    const { workflows, testRuns, sleep } = mockApi(["queued", "running", "validation_failed"]);
    const run = await workflows.waitForRun(RUN, { timeoutMs: 60_000 });
    expect(run).toMatchObject({ id: RUN, status: "validation_failed" });
    expect(testRuns.get).toHaveBeenCalledTimes(3);
    expect(testRuns.get).toHaveBeenCalledWith(RUN);
    expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([1000, 1000]);
  });

  it("[6.18] a failed run is an answer, not an error", async () => {
    const { workflows } = mockApi(["failed"]);
    await expect(workflows.waitForRun(RUN, { timeoutMs: 1000 })).resolves.toMatchObject({ status: "failed" });
  });

  it("[6.15] backs off five times after the first ten polls", async () => {
    const { workflows, sleep } = mockApi([...Array<string>(12).fill("running"), "succeeded"]);
    await workflows.waitForRun(RUN, { timeoutMs: 600_000 });
    expect(sleep.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([...Array<number>(10).fill(1000), 5000, 5000]);
  });

  it("[6.16] not ended by the deadline: RunTimedOut with the last status", async () => {
    const { workflows, testRuns } = mockApi(["running"]);
    const failure = await workflows.waitForRun(RUN, { timeoutMs: 3000 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RunTimedOut);
    expect(failure).toMatchObject({
      runId: RUN,
      timeoutMs: 3000,
      lastStatus: "running",
      message: `Test run ${RUN} didn't end within 3 s (its last status: running).`,
    });
    expect(testRuns.get).toHaveBeenCalledTimes(3);
  });

  it("[6.16] a deadline already past polls nothing: its last status unknown", async () => {
    const { workflows, testRuns } = mockApi();
    const failure = await workflows.waitForRun(RUN, { timeoutMs: 0 }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ lastStatus: null, message: `Test run ${RUN} didn't end within 0 s (its last status: unknown).` });
    expect(testRuns.get).not.toHaveBeenCalled();
  });

  it("[6.17] an aborted signal ends the wait with its reason", async () => {
    const { workflows, testRuns } = mockApi(["running"]);
    const controller = new AbortController();
    const reason = new Error("stopped");
    testRuns.get.mockImplementationOnce(async () => {
      controller.abort(reason);
      return runOf("running");
    });
    await expect(workflows.waitForRun(RUN, { timeoutMs: 60_000, signal: controller.signal })).rejects.toBe(reason);
    expect(testRuns.get).toHaveBeenCalledTimes(1);
  });

  it("[6.19] another refusal ends the wait as the API's error", async () => {
    const { workflows, testRuns } = mockApi();
    const gone = new TelfloApiError(404, "test_run_not_found", "m");
    testRuns.get.mockRejectedValueOnce(gone);
    await expect(workflows.waitForRun(RUN, { timeoutMs: 60_000 })).rejects.toBe(gone);
  });
});

describe("the default duration (drift)", () => {
  it("[6.14] is the OpenAPI document's", () => {
    const fragment = parse(readFileSync(new URL("../../../../apps/api/src/modules/public-api/openapi/test-runs.yaml", import.meta.url), "utf8")) as {
      components: { schemas: Record<string, { properties?: Record<string, { default?: unknown }> }> };
    };
    const defaults = Object.values(fragment.components.schemas).flatMap((schema) =>
      schema.properties?.durationSeconds?.default === undefined ? [] : [schema.properties.durationSeconds.default],
    );
    expect(defaults).toEqual([DEFAULT_TEST_RUN_DURATION_SECONDS]);
  });
});
