import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../errors.js";
import type { Actor } from "../organizations/service.js";
import type { IValidationRuleCheck } from "../validation-pipelines/service.js";
import { createRunRequestService, type RunRequest, type RunRequestServiceDependencies } from "./run-request-service.js";

/*
 * The run request service against mocked services: the order of its checks,
 * what each refusal spends and gives back, and what happens to the sample.
 * The public API's test-runs.integration.test.ts runs it end to end.
 */

const ORGANIZATION_ID = randomUUID();
const SAMPLE_ID = randomUUID();
const RUN_ID = randomUUID();

const actor = {
  context: { userId: randomUUID(), organizationId: ORGANIZATION_ID, role: "member" },
  email: "member@example.com",
} as unknown as Actor;

const YAML = "receivers: {}\nservice:\n  pipelines:\n    logs/in: {}\n";

const RULE = { kind: "ottl", target: "output", ottl: { context: "log", quantifier: "all", condition: "true" } };

function yamlRequest(overrides: Partial<RunRequest> = {}): RunRequest {
  return {
    yaml: YAML,
    sample: "{}",
    signal: "logs",
    pipeline: "logs/in",
    durationSeconds: 5,
    rules: [RULE],
    ...overrides,
  } as RunRequest;
}

function mocks() {
  const calls: string[] = [];
  const refund = vi.fn();
  const deps = {
    configurations: {
      versionIdOf: vi.fn(),
      getVersion: vi.fn(),
    },
    runs: {
      precheckQueue: vi.fn(async () => {
        calls.push("precheckQueue");
      }),
      queue: vi.fn(),
      queueFromYaml: vi.fn(async () => {
        calls.push("queueFromYaml");
        return { id: RUN_ID };
      }),
    },
    files: {
      prepareSave: vi.fn(async () => {
        calls.push("prepareSave");
        return { fileId: SAMPLE_ID };
      }),
      save: vi.fn(async () => {
        calls.push("save");
        return { id: SAMPLE_ID };
      }),
      remove: vi.fn(async () => {
        calls.push("remove");
      }),
    },
    ruleCheck: {
      check: vi.fn(),
      checkNewRules: vi.fn(async (_actor, _signal, rules: readonly unknown[]) => {
        calls.push("checkNewRules");
        return rules.map(() => ({ kind: "ottl", target: "output", pattern: null, ottl: RULE.ottl }));
      }),
    } as unknown as IValidationRuleCheck,
    rateLimiters: {
      testRunsPerUser: {
        admit: vi.fn(() => {
          calls.push("admit");
          return { isAdmitted: true as const, refund };
        }),
      },
      testFileUploadsPerUser: vi.fn(() => {
        calls.push("testFileUploadsPerUser");
      }),
    },
    log: { warn: vi.fn() },
  };
  const service = createRunRequestService(deps as unknown as RunRequestServiceDependencies);
  return { calls, refund, deps, service };
}

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe("the run request service", () => {
  it("checks, admits, checks the rules, stores the sample, queues, then removes the sample when it isn't kept", async () => {
    const { calls, service } = mocks();

    const answer = await service.queue(actor, ORGANIZATION_ID, yamlRequest(), { keepSample: false });

    expect(answer).toEqual({ id: RUN_ID });
    expect(calls).toEqual([
      "precheckQueue",
      "admit",
      "checkNewRules",
      "testFileUploadsPerUser",
      "prepareSave",
      "save",
      "queueFromYaml",
      "remove",
    ]);
  });

  it("keeps the sample when asked", async () => {
    const { calls, service } = mocks();

    await service.queue(actor, ORGANIZATION_ID, yamlRequest(), { keepSample: true });

    expect(calls).not.toContain("remove");
  });

  it("refuses a sample over 1 MiB 413 before anything", async () => {
    const { calls, service } = mocks();

    const error = await refusal(
      service.queue(actor, ORGANIZATION_ID, yamlRequest({ sample: "a".repeat(1_048_577) }), { keepSample: true }),
    );

    expect(error.statusCode).toBe(413);
    expect(calls).toEqual([]);
  });

  it("refuses a pipeline the text doesn't declare 422, before the prechecks", async () => {
    const { calls, service } = mocks();

    const error = await refusal(
      service.queue(actor, ORGANIZATION_ID, yamlRequest({ pipeline: "logs/other" }), { keepSample: true }),
    );

    expect(error.statusCode).toBe(422);
    expect(error.code).toBe("configuration_invalid");
    expect(calls).toEqual([]);
  });

  it("gives the run's minute back when a rule is refused, storing nothing", async () => {
    const { calls, refund, deps, service } = mocks();
    deps.ruleCheck.checkNewRules = vi.fn(async () => {
      throw new AppError("validation_rule_invalid", "The rule isn't valid.", 400);
    });

    await refusal(service.queue(actor, ORGANIZATION_ID, yamlRequest(), { keepSample: true }));

    expect(refund).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["precheckQueue", "admit"]);
  });

  it("removes the sample it stored when the queue refuses, even one the caller would keep", async () => {
    const { calls, deps, service } = mocks();
    deps.runs.queueFromYaml = vi.fn(async () => {
      throw new AppError("test_run_queue_full", "The queue is full.", 429);
    });

    await refusal(service.queue(actor, ORGANIZATION_ID, yamlRequest(), { keepSample: true }));

    expect(calls.at(-1)).toBe("remove");
  });
});
