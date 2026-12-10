import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { createTelfloApi, createWorkflows, type TestRun } from "@telflo/client";
import { createDb, createPool, type Database } from "@telflo/db";
import { truncateAll } from "@telflo/db/testing";
import { createFileStore } from "../../api/src/file-store/create-file-store.js";
import type { IFileStore } from "../../api/src/file-store/file-store.js";
import { createTestRunDispatcher, type TestRunDispatcher } from "../../api/src/modules/test-runs/dispatcher.js";
import { createTestRunQueueSignal, type TestRunQueueSignal } from "../../api/src/modules/test-runs/test-runs-dependencies.js";
import { loadSettings } from "../../api/src/settings.js";
import { fakeOttlEvaluatorMarker } from "../../api/src/testing/fake-ottl-evaluator.js";
import { UNCALLED_TESTING, useFakeOtelcolTesting } from "../../api/src/testing/otelcol-testing.js";
import { useFakeOttlEvaluator } from "../../api/src/testing/ottl-evaluator.js";
import { serviceAccountWithToken, useApiServer } from "../../cli/tests/api-harness.js";
import type { Session } from "../src/session.js";
import { call, connect } from "./support.js";

/*
 * run_test and get_test_run against the real API in process, the fake tester
 * and OTTL evaluator, and the real dispatcher: each wait of the workflow
 * carries the waiting runs to their end, as the API's own tests do.
 */

const tester = useFakeOtelcolTesting();
const evaluator = useFakeOttlEvaluator();

let root: string;
let store: IFileStore;
let signal: TestRunQueueSignal;
let db: Kysely<Database>;
const dispatchers: TestRunDispatcher[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "telflo-mcp-test-runs-"));
  store = await createFileStore({ kind: "local", root });
  signal = createTestRunQueueSignal();
  db = createDb(createPool(loadSettings(process.env).databaseUrl));
});

const api = useApiServer(() => ({
  fileStore: store,
  testing: { ...UNCALLED_TESTING, tester: tester.client, ottlEvaluator: evaluator.client, queued: signal },
}));

afterAll(async () => {
  await db?.destroy();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

const YAML = "receivers:\n  otlp:\n    protocols:\n      grpc: {}\nexporters:\n  debug: {}\nservice:\n  pipelines:\n    logs/in:\n      receivers: [otlp]\n      exporters: [debug]\n";

const spec = (condition = "body != nil") => `
signal: logs
pipeline: logs/in
duration: 2
sample_text: '{"resourceLogs":[]}'
rules:
  - name: total
    context: log
    quantifier: count
    condition: "true"
    count: { operator: gte, value: 1 }
  - context: log
    quantifier: any
    condition: ${JSON.stringify(condition)}
`;

/** The dispatcher carrying every waiting run to its end. */
async function runAll(): Promise<void> {
  const dispatcher = createTestRunDispatcher({
    db,
    fileStore: store,
    tester: tester.client,
    evaluator: evaluator.client,
    organizationVariables: UNCALLED_TESTING.organizationVariables,
    queued: signal,
    runsPerTester: 4,
    log: { warn: () => undefined, error: () => undefined },
  });
  dispatchers.push(dispatcher);
  await dispatcher.tick();
  await dispatcher.settled();
}

let tokens: string[];

async function session(): Promise<Session> {
  const account = await serviceAccountWithToken(api.ownerDb, "write");
  tokens.push(account.token);
  const real = createTelfloApi({ baseUrl: api.origin, token: account.token });
  // Each wait between polls carries the waiting runs: the next poll sees them ended.
  return { kind: "ready", client: { server: api.origin, organizationId: null, api: real, workflows: createWorkflows({ api: real, sleep: () => runAll() }) } };
}

beforeEach(async () => {
  await truncateAll(api.ownerDb);
  tokens = [];
  api.logLines.length = 0;
  tester.fake.takeRequests();
  evaluator.fake.takeRequests();
});

afterEach(async () => {
  for (const dispatcher of dispatchers.splice(0)) await dispatcher.stop();
  expect(tester.fake.takeViolations()).toEqual([]);
  expect(evaluator.fake.takeViolations()).toEqual([]);
  expect(tokens.some((token) => api.logLines.some((line) => line.includes(token)))).toBe(false);
});

describe("run_test against the API", () => {
  it("runs a spec on a YAML to its end, results named; a failing rule is a result; get_test_run reads the run", async () => {
    const client = await connect(await session());
    const passed = await call(client, "run_test", { spec: spec(), yaml: YAML });
    expect(passed.structured).toMatchObject({ ended: true, status: "succeeded", rules: "inline", source: { kind: "yaml" } });
    expect((passed.structured?.run as TestRun).validationResults?.map(({ position, name, passed: ok }) => ({ position, name, ok }))).toEqual([
      { position: 1, name: "total", ok: true },
      { position: 2, name: "rule 2", ok: true },
    ]);
    const failed = await call(client, "run_test", { spec: spec(`body == "${fakeOttlEvaluatorMarker("fail")}"`), yaml: YAML });
    expect(failed).toMatchObject({ isError: false, structured: { ended: true, status: "validation_failed" } });
    const read = await call(client, "get_test_run", { run_id: failed.structured?.runId as string });
    expect(read.structured).toMatchObject({ status: "validation_failed" });
  });

  it("saves a spec's rules to a stored version, then runs the saved ones", async () => {
    const client = await connect(await session());
    const created = (await call(client, "create_configuration", { name: "logs", yaml: YAML })).structured as { id: string };
    const saved = await call(client, "run_test", { spec: spec(), configuration_id: created.id, version: 1, rules: "save" });
    expect(saved.structured).toMatchObject({ ended: true, status: "succeeded", rules: "save", saved: { pipeline: "logs/in" } });
    expect(((await call(client, "get_validation_rules", { configuration_id: created.id })).structured?.items as unknown[]).length).toBe(1);
    const again = await call(client, "run_test", { spec: spec(), configuration_id: created.id, rules: "saved" });
    expect(again.structured).toMatchObject({ ended: true, status: "succeeded", rules: "saved", rulesIgnored: 2 });
  });
});
