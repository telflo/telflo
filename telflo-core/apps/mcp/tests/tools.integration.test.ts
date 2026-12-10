import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTelfloApi, createWorkflows } from "@telflo/client";
import { truncateAll } from "@telflo/db/testing";
import { UNCALLED_TESTING } from "../../api/src/testing/otelcol-testing.js";
import { useFakeOtelcolValidator } from "../../api/src/testing/otelcol-validator.js";
import { useFakeOttlEvaluator } from "../../api/src/testing/ottl-evaluator.js";
import { personWithToken, serviceAccountWithToken, useApiServer } from "../../cli/tests/api-harness.js";
import { sessionOf, type Session } from "../src/session.js";
import { call, connect } from "./support.js";

/*
 * The MCP server's tools against the real API in process (the CLI's
 * harness: buildServer on the test database), its opamp-server, validator
 * and OTTL evaluator the API's fakes: each tool once, through an MCP client
 * in memory. Tokens are made at run time; no log line may hold one.
 */

const validator = useFakeOtelcolValidator();
const evaluator = useFakeOttlEvaluator();
const api = useApiServer(() => ({ otelcolValidator: validator.client, testing: { ...UNCALLED_TESTING, ottlEvaluator: evaluator.client } }));

const YAML = "receivers:\n  otlp:\n    protocols:\n      grpc: {}\nexporters:\n  debug: {}\nservice:\n  pipelines:\n    traces:\n      receivers: [otlp]\n      exporters: [debug]\n";
const INVALID_YAML = YAML.replace(/otlp/g, "unknown_thing");

let tokens: string[];

async function session(access: "read" | "write" = "write"): Promise<Session> {
  const account = await serviceAccountWithToken(api.ownerDb, access);
  tokens.push(account.token);
  const real = createTelfloApi({ baseUrl: api.origin, token: account.token });
  return { kind: "ready", client: { server: api.origin, organizationId: null, api: real, workflows: createWorkflows({ api: real }) } };
}

beforeEach(async () => {
  await truncateAll(api.ownerDb);
  tokens = [];
  api.logLines.length = 0;
  validator.fake.takeRequests();
  evaluator.fake.takeRequests();
});

afterEach(() => {
  expect(tokens.some((token) => api.logLines.some((line) => line.includes(token)))).toBe(false);
  expect(validator.fake.takeViolations()).toEqual([]);
  expect(evaluator.fake.takeViolations()).toEqual([]);
});

describe("the MCP server against the API", () => {
  it("whoami, list_organizations and list_flows answer for the token", async () => {
    const client = await connect(await session());
    expect((await call(client, "whoami")).structured).toMatchObject({ server: api.origin, kind: "service_account", access: "write" });
    expect(((await call(client, "list_organizations")).structured?.items as unknown[]).length).toBe(1);
    expect((await call(client, "list_flows")).structured).toEqual({ items: [] });
    expect(await call(client, "get_flow", { slug: "nope" })).toMatchObject({ isError: true, structured: { error: { code: "flow_not_found", status: 404 } } });
  });

  it("whoami reports the organization the server acts in: TELFLO_ORG for a personal token, a service account's own", async () => {
    const person = await personWithToken(api.ownerDb);
    const account = await serviceAccountWithToken(api.ownerDb);
    tokens.push(person.token, account.token);
    const personal = await connect(sessionOf({ env: { TELFLO_TOKEN: person.token, TELFLO_SERVER: api.origin, TELFLO_ORG: person.organizationId } }));
    expect((await call(personal, "whoami")).structured).toMatchObject({ server: api.origin, kind: "person", organizationId: person.organizationId });
    const service = await connect(sessionOf({ env: { TELFLO_TOKEN: account.token, TELFLO_SERVER: api.origin } }));
    expect((await call(service, "whoami")).structured).toMatchObject({ kind: "service_account", organizationId: account.organizationId });
  });

  it("a configuration's life: create, read, push (invalid, then a new version), publish, its rules, validated and linted", async () => {
    const client = await connect(await session());
    const created = (await call(client, "create_configuration", { name: `mcp-${randomUUID()}`, yaml: YAML })).structured as { id: string };
    expect((await call(client, "list_configurations")).structured?.items).toHaveLength(1);
    expect((await call(client, "get_configuration", { configuration_id: created.id })).structured).toMatchObject({
      configuration: { latestVersionNumber: 1 },
      versions: [{ versionNumber: 1, status: "draft" }],
    });
    const invalid = await call(client, "push_configuration_version", { configuration_id: created.id, yaml: INVALID_YAML, target: 1 });
    expect(invalid).toMatchObject({ isError: false, structured: { status: "invalid" } });
    expect((await call(client, "publish_configuration_version", { configuration_id: created.id, version: 1 })).structured).toMatchObject({ status: "published" });
    const pushed = await call(client, "push_configuration_version", { configuration_id: created.id, yaml: YAML, target: "new", label: "second", publish: true });
    expect(pushed.structured).toEqual({ status: "saved", action: "appended", versionNumber: 2, published: true });
    expect((await call(client, "get_configuration_version", { configuration_id: created.id })).structured).toMatchObject({ versionNumber: 2, chosen: "latest", version: { yaml: YAML } });
    expect((await call(client, "get_validation_rules", { configuration_id: created.id })).structured).toEqual({ versionNumber: 2, chosen: "latest", items: [] });
    const validated = await call(client, "validate_configuration", { yaml: YAML, configuration_id: created.id });
    expect(validated.structured).toMatchObject({ valid: true, pinnedFrom: { configurationId: created.id, versionNumber: 2 } });
    expect((await call(client, "lint_ottl", { context: "log", expressions: ['attributes["env"] == "prod"'] })).structured).toMatchObject({ valid: true, checked: 1 });
  });

  it("a fleet's life: create it, list it and its groups, send its Default group a published version, add a group", async () => {
    const client = await connect(await session());
    const configuration = (await call(client, "create_configuration", { name: `mcp-${randomUUID()}`, yaml: YAML })).structured as { id: string };
    const fleet = (await call(client, "create_fleet", { label: `edge-${randomUUID()}`, type: "server" })).structured as { id: string };
    expect((await call(client, "list_fleets")).structured?.items).toHaveLength(1);
    const groups = (await call(client, "list_groups", { fleet_id: fleet.id })).structured?.items as Array<{ id: string; isDefault: boolean }>;
    const defaultId = groups.find((group) => group.isDefault)!.id;
    const draft = await call(client, "assign_version", { fleet_id: fleet.id, configuration_id: configuration.id, group_id: defaultId, version: 1 });
    expect(draft).toMatchObject({ isError: true, structured: { error: { code: "configuration_version_not_published", status: 422 } } });
    await call(client, "publish_configuration_version", { configuration_id: configuration.id, version: 1 });
    const assigned = await call(client, "assign_version", { fleet_id: fleet.id, configuration_id: configuration.id, group_id: defaultId, version: 1 });
    expect(assigned.structured).toMatchObject({ versionNumber: 1, group: { id: defaultId, isDefault: true } });
    const created = await call(client, "create_group", { fleet_id: fleet.id, configuration_id: configuration.id, name: "edge-east", version: 1 });
    expect(created.structured).toMatchObject({ versionNumber: 1, group: { name: "edge-east", isDefault: false } });
    expect((await call(client, "list_groups", { fleet_id: fleet.id })).structured?.items).toHaveLength(2);
  });

  it("a read token's write is a tool error saying the token is read-only", async () => {
    const client = await connect(await session("read"));
    expect(await call(client, "create_configuration", { name: "x", yaml: YAML })).toMatchObject({
      isError: true,
      structured: { error: { message: "This token is read-only: it can't make changes.", status: 403 } },
    });
  });
});
