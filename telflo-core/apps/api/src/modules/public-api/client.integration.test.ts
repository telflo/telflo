import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import {
  createTelfloApi,
  createWorkflows,
  parseTestSpec,
  specRuleRefusal,
  TelfloApiError,
  TelfloServerVersionError,
  TestSpecError,
  type TelfloApi,
} from "@telflo/client";
import { createDb, createPool, type Database } from "@telflo/db";
import { addApiToken, addMembership, addServiceAccount, createUserWithOrganization, truncateAll } from "@telflo/db/testing";
import { createFileStore } from "../../file-store/create-file-store.js";
import type { IFileStore } from "../../file-store/file-store.js";
import { TEST_RATE_LIMITS } from "../../http/rate-limits.js";
import { createInMemoryMailer } from "../../mail/in-memory-mailer.js";
import { buildServer } from "../../server.js";
import { loadSettings, type AppSettings } from "../../settings.js";
import { fakeOttlEvaluatorMarker } from "../../testing/fake-ottl-evaluator.js";
import { useFakeOpampServer } from "../../testing/opamp-server.js";
import { UNCALLED_TESTING, useFakeOtelcolTesting } from "../../testing/otelcol-testing.js";
import { useFakeOtelcolValidator } from "../../testing/otelcol-validator.js";
import { useFakeOttlEvaluator } from "../../testing/ottl-evaluator.js";
import { createTestRunDispatcher, type TestRunDispatcher, type TestRunDispatcherLog } from "../test-runs/dispatcher.js";
import { createTestRunQueueSignal, type TestRunQueueSignal } from "../test-runs/test-runs-dependencies.js";

/*
 * @telflo/client against the real server (row 7.12): createTelfloApi with a
 * `fetch` that is the server's inject, so each request goes through the
 * public plugin, its token check and the services, and each reply through
 * the client's transport. Each workflow runs once: pushVersion to a draft
 * with publish and as a new version, pullVersion, collectorOf, rulesOf,
 * createGroup and assignVersion on a fleet the client made, and runTests
 * with its rules saved then waitForRun, the run carried to its end by the
 * dispatcher. Refusals arrive as TelfloApiError with the envelope's code,
 * and a rule's 400 is named as the spec names it (specRuleRefusal).
 *
 * The replies' shapes are the routes' integration tests' to check against
 * the OpenAPI document; here, that the client reads what the server sends.
 * The client sends no If-Match (rows 3.18, 3.35), so no 412 reaches it.
 */

const opamp = useFakeOpampServer();
const validator = useFakeOtelcolValidator();
const tester = useFakeOtelcolTesting();
const evaluator = useFakeOttlEvaluator();

const ORIGIN = "http://telflo.test";

/** A text the fake validator passes, with the pipeline the spec runs. */
const YAML = (comment: string) =>
  [`# ${comment}`, "receivers:", "  otlp:", "exporters:", "  debug:", "service:", "  pipelines:", "    logs/app:", "      receivers: [otlp]", "      exporters: [debug]", ""].join("\n");

/** The sample, which the fake tester echoes as the run's output. */
const SAMPLE = '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"stringValue":"hello"}}]}]}]}';

/** A spec as a person writes one, its sample inline. */
const SPEC = `
name: Logs reach the output
signal: logs
pipeline: logs/app
sample_text: '${SAMPLE}'
rules:
  - name: every record has a body
    context: log
    quantifier: all
    condition: body != nil
`;

/**
 * A `fetch` that is `server.inject`: the request's method, path, headers and
 * body in, the reply's status, headers and bytes out.
 */
function injectFetch(server: FastifyInstance): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = init?.body === undefined || init.body === null ? undefined : Buffer.from(init.body as ArrayBuffer);
    const reply = await server.inject({
      method: (init?.method ?? "GET") as "GET",
      url: url.pathname + url.search,
      headers: Object.fromEntries(new Headers(init?.headers)),
      ...(body === undefined ? {} : { payload: body }),
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(reply.headers)) {
      if (value === undefined) continue;
      for (const each of [value].flat()) headers.append(name, String(each));
    }
    const nullBody = reply.statusCode === 204 || reply.statusCode === 205 || reply.statusCode === 304;
    return new Response(nullBody ? null : reply.rawPayload, { status: reply.statusCode, headers });
  }) as typeof fetch;
}

/** A dispatcher log that keeps nothing: the test-runs suite checks what it logs. */
const QUIET_LOG: TestRunDispatcherLog = { warn: () => undefined, error: () => undefined };

describe("@telflo/client against the real server", () => {
  let settings: AppSettings;
  let db: Kysely<Database>;
  let ownerDb: Kysely<Database>;
  let root: string;
  let store: IFileStore;
  let signal: TestRunQueueSignal;
  let server: FastifyInstance;
  const dispatchers: TestRunDispatcher[] = [];

  beforeAll(async () => {
    settings = loadSettings(process.env);
    ownerDb = createDb(createPool(process.env.TELFLO_MIGRATION_DATABASE_URL!));
    db = createDb(createPool(settings.databaseUrl));
    root = await mkdtemp(join(tmpdir(), "telflo-client-"));
    store = await createFileStore({ kind: "local", root });
    signal = createTestRunQueueSignal();
    server = buildServer({
      opampServer: opamp.client,
      otelcolValidator: validator.client,
      fileStore: store,
      testing: { ...UNCALLED_TESTING, tester: tester.client, ottlEvaluator: evaluator.client, queued: signal },
      settings,
      db,
      mailer: createInMemoryMailer(),
      rateLimits: TEST_RATE_LIMITS,
    });
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    await db.destroy();
    await ownerDb.destroy();
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await truncateAll(ownerDb);
    tester.fake.setHealth("ready");
    tester.fake.takeRequests();
    evaluator.fake.takeRequests();
    validator.fake.takeRequests();
  });

  afterEach(async () => {
    for (const dispatcher of dispatchers.splice(0)) await dispatcher.stop();
    expect(tester.fake.takeViolations()).toEqual([]);
    expect(evaluator.fake.takeViolations()).toEqual([]);
    expect(validator.fake.takeViolations()).toEqual([]);
  });

  /** A group organization's service account, and the client over its write token (each reply through `reply`, when given). */
  const clientOfNewOrganization = async (reply: (response: Response) => Response = (response) => response): Promise<TelfloApi> => {
    const at = new Date(Date.now() - 60_000);
    const admin = await createUserWithOrganization(ownerDb, { user: { email: `person-${randomUUID()}@example.com` } });
    const { organization } = await addMembership(ownerDb, { userId: admin.user.id, role: "admin" });
    const { user } = await addServiceAccount(ownerDb, { organizationId: organization.id, createdAt: at });
    const { token } = await addApiToken(ownerDb, { organizationId: organization.id, serviceAccountUserId: user.id, created_at: at, access: "write" });
    const inject = injectFetch(server);
    const fetch = (async (...args: Parameters<typeof globalThis.fetch>) => reply(await inject(...args))) as typeof globalThis.fetch;
    return createTelfloApi({ baseUrl: ORIGIN, token, fetch, userAgent: "telflo-client-test/1" });
  };

  it("reads the server's release before its first change: dev from a checkout; a reply without one (before 0.2.8) refuses the change, nothing sent", async () => {
    const seen: (string | null)[] = [];
    const api = await clientOfNewOrganization((response) => (seen.push(response.headers.get("telflo-version")), response));
    await api.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("one") });
    expect(seen).toEqual(["dev", "dev"]);

    const older = await clientOfNewOrganization((response) => {
      const headers = new Headers(response.headers);
      headers.delete("telflo-version");
      return new Response(response.body, { status: response.status, headers });
    });
    const refused = await older.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("two") }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(TelfloServerVersionError);
    expect(refused).toMatchObject({ serverVersion: null });
    expect((await older.configurations.list()).items).toEqual([]);
  });

  /** Claims and carries every waiting run to its end, as the dispatcher's own tests do. */
  const runAll = async () => {
    const dispatcher = createTestRunDispatcher({
      db,
      fileStore: store,
      tester: tester.client,
      evaluator: evaluator.client,
      organizationVariables: UNCALLED_TESTING.organizationVariables,
      queued: signal,
      runsPerTester: 4,
      log: QUIET_LOG,
    });
    dispatchers.push(dispatcher);
    await dispatcher.tick();
    await dispatcher.settled();
  };

  it("pushes to a draft with publish and as a new version, pulls each, and reads the latest's collector", async () => {
    const api = await clientOfNewOrganization();
    const workflows = createWorkflows({ api });
    const configuration = await api.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("one") });

    expect(await workflows.pushVersion({ configurationId: configuration.id, yaml: YAML("two"), target: { version: 1 }, publish: true })).toEqual({
      status: "saved",
      action: "patched",
      versionNumber: 1,
      published: true,
    });
    expect(await workflows.pushVersion({ configurationId: configuration.id, yaml: YAML("three"), target: "new", label: "next" })).toEqual({
      status: "saved",
      action: "appended",
      versionNumber: 2,
      published: false,
    });

    const latest = await workflows.pullVersion({ configurationId: configuration.id });
    expect({ versionNumber: latest.versionNumber, yaml: latest.version.yaml, label: latest.version.label }).toEqual({ versionNumber: 2, yaml: YAML("three"), label: "next" });
    const first = await workflows.pullVersion({ configurationId: configuration.id, version: 1 });
    expect({ versionNumber: first.versionNumber, yaml: first.version.yaml, status: first.version.status }).toEqual({ versionNumber: 1, yaml: YAML("two"), status: "published" });
    expect(first.chosen).not.toEqual(latest.chosen);

    const pin = await workflows.collectorOf({ configurationId: configuration.id });
    expect(pin).toMatchObject({ versionNumber: 2, distribution: latest.version.distribution, collectorVersion: latest.version.collectorVersion });

    // An invalid text is an answer, not an error: the validator's errors, nothing saved.
    const invalid = await workflows.pushVersion({ configurationId: configuration.id, yaml: "receivers:\n  unknown_thing:\n", target: "new" });
    expect(invalid.status).toBe("invalid");
    expect((await api.configurations.listVersions(configuration.id)).items).toHaveLength(2);
  });

  it("makes a fleet, reads it back, creates a group on a named version and assigns it another", async () => {
    const api = await clientOfNewOrganization();
    const workflows = createWorkflows({ api });
    const configuration = await api.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("one") });
    await workflows.pushVersion({ configurationId: configuration.id, yaml: YAML("one"), target: { version: 1 }, publish: true });
    await workflows.pushVersion({ configurationId: configuration.id, yaml: YAML("two"), target: "new", publish: true });

    const fleet = await api.fleets.create({ label: `edge-${randomUUID()}`, type: "server" });
    expect(await api.fleets.get(fleet.id)).toMatchObject({ id: fleet.id, label: fleet.label, type: "server", status: "active" });

    const created = await workflows.createGroup({ fleetId: fleet.id, name: "edge-east", configurationId: configuration.id, version: 2 });
    expect(created).toMatchObject({ versionNumber: 2, group: { name: "edge-east", configurationId: configuration.id, versionNumber: 2 } });

    const assigned = await workflows.assignVersion({ fleetId: fleet.id, groupId: created.group.id, configurationId: configuration.id, version: 1 });
    expect(assigned).toMatchObject({ versionNumber: 1, group: { id: created.group.id, versionNumber: 1 } });
    expect(await api.fleets.getGroup(fleet.id, created.group.id)).toMatchObject({ versionNumber: 1 });
  });

  it("runs a spec with its rules saved on the version, then waits for it as the dispatcher carries it to its end", async () => {
    const api = await clientOfNewOrganization();
    const workflows = createWorkflows({ api, sleep: async () => undefined });
    const configuration = await api.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("one") });
    const spec = await parseTestSpec(SPEC, { readFile: () => "" });

    const started = await workflows.runTests({ spec, source: { configurationId: configuration.id, version: 1 }, rules: "save" });
    expect(started).toMatchObject({ source: { kind: "version", versionNumber: 1 }, rules: "save", rulesIgnored: 0, saved: { created: true, pipeline: "logs/app" } });

    const saved = await workflows.rulesOf({ configurationId: configuration.id });
    expect(saved.items.map((pipeline) => [pipeline.pipeline, pipeline.rules.map((rule) => rule.name)])).toEqual([["logs/app", ["every record has a body"]]]);

    await runAll();
    const run = await workflows.waitForRun(started.runId, { timeoutMs: started.waitTimeoutMs });
    expect(run).toMatchObject({ id: started.runId, status: "succeeded", success: true });
    expect(run.validationResults).toMatchObject([{ name: "every record has a body", position: 1, passed: true }]);
    expect(new TextDecoder().decode(await api.testRuns.output(started.runId))).toContain("hello");
  });

  it("answers a refusal as TelfloApiError with the envelope's code, and a rule's 400 as the spec names it", async () => {
    const api = await clientOfNewOrganization();
    const workflows = createWorkflows({ api });

    const missing = await api.configurations.get(randomUUID()).catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(TelfloApiError);
    expect(missing).toMatchObject({ status: 404, code: "configuration_not_found" });

    const label = `edge-${randomUUID()}`;
    await api.fleets.create({ label, type: "server" });
    const taken = await api.fleets.create({ label, type: "server" }).catch((error: unknown) => error);
    expect(taken).toBeInstanceOf(TelfloApiError);
    expect(taken).toMatchObject({ status: 409, code: "fleet_label_taken" });

    // The evaluator refuses the second rule: the spec's place for it, nothing queued.
    const configuration = await api.configurations.create({ name: `edge-${randomUUID()}`, yaml: YAML("one") });
    const spec = await parseTestSpec(SPEC, { readFile: () => "" });
    const broken = { ...spec.rules[0]!, ottl: { ...spec.rules[0]!.ottl!, condition: `body == "${fakeOttlEvaluatorMarker("invalid")}"` } };
    const refused = await workflows
      .runTests({ spec: { ...spec, rules: [spec.rules[0]!, broken] }, source: { configurationId: configuration.id } })
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 400, code: "validation_rule_invalid" });
    const named = specRuleRefusal(refused);
    expect(named).toBeInstanceOf(TestSpecError);
    expect(named?.field).toBe("rules[1]");
  });
});
