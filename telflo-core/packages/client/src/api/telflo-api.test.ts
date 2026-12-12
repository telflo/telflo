import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { TelfloApiError, TelfloArgumentError, TelfloTransportError, UNEXPECTED_REPLY_MESSAGE } from "./errors.js";
import { envelope, fakeFetch, json } from "./fake-fetch.test-helper.js";
import { MAXIMUM_PAGES, REPEATED_CURSOR_MESSAGE, TOO_MANY_PAGES_MESSAGE } from "./paging.js";
import { MINIMUM_SERVER_VERSION, SERVER_TOO_OLD_MESSAGE, TelfloServerVersionError } from "./server-version.js";
import { createTelfloApi, TELFLO_API_CHANGES, TELFLO_API_OPERATIONS, type TelfloApi } from "./telflo-api.js";

/*
 * TelfloApi against a fake fetch: every operation of the OpenAPI document
 * has its method, and each method sends the request the document names,
 * with the headers, the path's encoding and the body, and answers the
 * reply or throws in fixed words. The transport's own rules (retries,
 * timeouts, caps) are transport.test.ts's.
 */

const SERVER = "https://telflo.example";
const PREFIX = `${SERVER}/api/public/v1`;
const TOKEN = "tf_test-token";
const ORGANIZATION = "6a1c0d6e-1c1f-4f7e-9d1e-0c9b8a7f6e5d";
const CONFIGURATION = "3e1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";

function apiWith(...answers: Parameters<typeof fakeFetch>) {
  const fake = fakeFetch(...answers);
  const api = createTelfloApi({
    baseUrl: SERVER,
    token: TOKEN,
    organizationId: ORGANIZATION,
    userAgent: "telflo-test/1",
    fetch: fake.fetch,
    // These test the requests themselves; "the server's release" tests the check.
    checkServerVersion: false,
  });
  return { api, calls: fake.calls };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );
}

/** Every operationId of the OpenAPI document's fragments (the API's apps/api/src/modules/public-api/openapi/). */
function documentedOperationIds(): string[] {
  const folder = new URL("../../../../apps/api/src/modules/public-api/openapi/", import.meta.url);
  return readdirSync(folder)
    .filter((name) => name.endsWith(".yaml"))
    .flatMap((name) => {
      const fragment = parse(readFileSync(new URL(name, folder), "utf8")) as { paths?: Record<string, Record<string, { operationId?: unknown }>> } | null;
      return Object.values(fragment?.paths ?? {}).flatMap((item) =>
        Object.values(item).flatMap((operation) => (typeof operation.operationId === "string" ? [operation.operationId] : [])),
      );
    });
}

describe("TelfloApi's operations", () => {
  const operationIds = documentedOperationIds();

  it("has a method for every operationId in the OpenAPI document, and none for an operation it doesn't have [2.29]", () => {
    expect(Object.keys(TELFLO_API_OPERATIONS).sort()).toEqual([...operationIds].sort());
    const api = createTelfloApi({ baseUrl: SERVER, fetch: fakeFetch().fetch });
    for (const [operationId, [resource, method]] of Object.entries(TELFLO_API_OPERATIONS)) {
      const group = api[resource] as unknown as Record<string, unknown>;
      expect(typeof group[method], operationId).toBe("function");
    }
  });
});

describe("TelfloApi's requests", () => {
  it("sends the token, the organization, Accept and User-Agent, and follows no redirect [2.2, 2.3, 2.6, 2.7, 2.8]", async () => {
    const { api, calls } = apiWith(json(200, { id: CONFIGURATION }));

    await api.configurations.get(CONFIGURATION);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: `${PREFIX}/configurations/${CONFIGURATION}`,
      redirect: "manual",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "x-telflo-org": ORGANIZATION,
        accept: "application/json",
        "user-agent": "telflo-test/1",
      },
    });
  });

  it.each<[string, (api: TelfloApi) => Promise<unknown>, Response]>([
    ["/whoami", (api) => api.session.whoami(), json(200, { kind: "service_account" })],
    ["/orgs", (api) => api.organizations.list(), json(200, { items: [], nextCursor: null })],
    ["/validate/anonymous", (api) => api.validation.validateAnonymous({ yaml: "receivers: {}\n" }), json(200, { valid: true })],
    ["/health", (api) => api.health.get(), json(200, { status: "ok" })],
    ["/flows", (api) => api.flows.list(), json(200, { items: [], nextCursor: null })],
    ["/flows/{slug}", (api) => api.flows.get("otlp-to-debug"), json(200, { slug: "otlp-to-debug" })],
  ])("sends no X-Telflo-Org on %s, which acts in no organization [2.3, 2.4, 7.2]", async (_path, call, answer) => {
    const { api, calls } = apiWith(answer);

    await call(api);

    expect(calls[0]?.headers["x-telflo-org"]).toBeUndefined();
  });

  it("asks a function for the organization on each request, and sends none when it answers none [2.5]", async () => {
    const organizationId = vi.fn(async () => undefined as string | undefined);
    const fake = fakeFetch(json(200, { id: CONFIGURATION }));
    const api = createTelfloApi({ baseUrl: SERVER, token: TOKEN, organizationId, fetch: fake.fetch });

    await api.configurations.get(CONFIGURATION);

    expect(organizationId).toHaveBeenCalledTimes(1);
    expect(fake.calls[0]?.headers["x-telflo-org"]).toBeUndefined();
  });

  it("sends no Authorization without a token [2.2]", async () => {
    const fake = fakeFetch(json(200, { valid: true }));
    const api = createTelfloApi({ baseUrl: SERVER, fetch: fake.fetch });

    await api.validation.validateAnonymous({ yaml: "receivers: {}\n" });

    expect(fake.calls[0]?.headers.authorization).toBeUndefined();
  });

  it("sends a body as JSON, and the version's number and ?validate in the path and query [2.1]", async () => {
    const { api, calls } = apiWith(json(200, { versionNumber: 3 }));

    await api.configurations.updateVersion(CONFIGURATION, 3, { yaml: "receivers: {}\n" }, { validate: true });

    expect(calls[0]).toMatchObject({
      method: "PATCH",
      url: `${PREFIX}/configurations/${CONFIGURATION}/versions/3?validate=true`,
      body: JSON.stringify({ yaml: "receivers: {}\n" }),
    });
    expect(calls[0]?.headers["content-type"]).toContain("application/json");
  });

  it("sends a versions list's ?status and an append's ?validate, only when given [3.17]", async () => {
    const { api, calls } = apiWith(
      json(200, { items: [], nextCursor: null }),
      json(200, { items: [], nextCursor: null }),
      json(201, { versionNumber: 2 }),
      json(201, { versionNumber: 3 }),
    );

    await api.configurations.listVersions(CONFIGURATION, { status: "draft" });
    await api.configurations.listVersions(CONFIGURATION);
    await api.configurations.createVersion(CONFIGURATION, { yaml: "a: 1\n" }, { validate: false });
    await api.configurations.createVersion(CONFIGURATION, { yaml: "a: 1\n" });

    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${PREFIX}/configurations/${CONFIGURATION}/versions?status=draft`,
      `GET ${PREFIX}/configurations/${CONFIGURATION}/versions`,
      `POST ${PREFIX}/configurations/${CONFIGURATION}/versions?validate=false`,
      `POST ${PREFIX}/configurations/${CONFIGURATION}/versions`,
    ]);
  });

  it("keeps a pipeline name's / and encodes the rest of it [2.24]", async () => {
    const { api, calls } = apiWith(json(200, { pipeline: "logs/a b" }));

    await api.validationPipelines.replaceRules(CONFIGURATION, 1, "logs/a b", { signal: "logs", rules: [] });

    expect(calls[0]?.url).toBe(`${PREFIX}/configurations/${CONFIGURATION}/versions/1/validation-pipelines/logs/a%20b`);
  });

  it.each([".", ".."])("refuses an id of %s before any request: a URL would resolve it away [2.24]", async (id) => {
    const { api, calls } = apiWith();

    expect(await refusal(api.configurations.get(id))).toBeInstanceOf(TelfloArgumentError);
    expect(
      await refusal(api.validationPipelines.replaceRules(CONFIGURATION, 1, `logs/${id}`, { signal: "logs", rules: [] })),
    ).toBeInstanceOf(TelfloArgumentError);
    expect(calls).toEqual([]);
  });

  it("encodes an id's reserved characters [2.24]", async () => {
    const { api, calls } = apiWith(json(200, { slug: "a/b" }));

    await api.flows.get("a/b?c");

    expect(calls[0]?.url).toBe(`${PREFIX}/flows/a%2Fb%3Fc`);
  });

  it("reads one fleet at its own path, in the organization [7.5]", async () => {
    const { api, calls } = apiWith(json(200, { id: CONFIGURATION }));

    await api.fleets.get(CONFIGURATION);

    expect(calls[0]).toMatchObject({ method: "GET", url: `${PREFIX}/fleets/${CONFIGURATION}`, headers: { "x-telflo-org": ORGANIZATION } });
  });

  it("follows every page of a paged list, 100 at a time, and stops on a cursor answered twice [2.22]", async () => {
    const { api, calls } = apiWith(
      json(200, { items: [{ id: "a" }], nextCursor: "one" }),
      json(200, { items: [{ id: "b" }], nextCursor: null }),
    );

    expect(await api.configurations.listAll()).toEqual([{ id: "a" }, { id: "b" }]);
    expect(calls.map((call) => new URL(call.url).search)).toEqual(["?limit=100", "?limit=100&cursor=one"]);

    const looping = apiWith(
      json(200, { items: [], nextCursor: "same" }),
      json(200, { items: [], nextCursor: "same" }),
    );
    const error = await refusal(looping.api.fleets.listAll());
    expect(error).toBeInstanceOf(TelfloTransportError);
    expect((error as Error).message).toBe(REPEATED_CURSOR_MESSAGE);
  });

  it("answers a run's output as its bytes, exactly [2.12, 2.27]", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0xff, 0x0a]);
    const { api, calls } = apiWith(new Response(bytes, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } }));

    expect(await api.testRuns.output("run-1")).toEqual(bytes);
    expect(calls[0]?.headers.accept).toBe("text/plain, application/json");
  });
});

describe("TelfloApi's refusals", () => {
  it("throws the error envelope's code, words and details, its control characters flattened [2.16]", async () => {
    const { api } = apiWith(
      json(422, { error: { code: "configuration_invalid", message: "The configuration\nisn't valid.", details: { errors: [] } } }),
    );

    const error = await refusal(api.configurations.create({ name: "a", yaml: "x" }));

    expect(error).toBeInstanceOf(TelfloApiError);
    expect(error).toMatchObject({ status: 422, code: "configuration_invalid", message: "The configuration isn't valid.", details: { errors: [] } });
  });

  it.each<[number, string]>([
    [413, "The request is larger than the server accepts."],
    [502, "The server couldn't be reached (502)."],
    [504, "The server took too long (504)."],
    [500, "Unexpected reply (HTTP 500)."],
  ])("answers a %i that isn't the envelope in the client's words, never the reply's body [2.18]", async (status, message) => {
    const { api } = apiWith(new Response("<html>secret</html>", { status, headers: { "content-type": "text/html" } }));

    const error = await refusal(api.fleets.list());

    expect(error).toMatchObject({ status, code: null, message });
  });

  it("answers a 2xx that isn't JSON as invalid_reply [2.20]", async () => {
    const { api } = apiWith(new Response("not json", { status: 200, headers: { "content-type": "application/json" } }));

    const error = await refusal(api.flows.list());

    expect(error).toBeInstanceOf(TelfloTransportError);
    expect(error).toMatchObject({ kind: "invalid_reply" });
  });

  it("refuses a base URL that isn't http or https [2.25]", () => {
    expect(() => createTelfloApi({ baseUrl: "ftp://telflo.example" })).toThrow(TelfloArgumentError);
    expect(() => createTelfloApi({ baseUrl: "not a url" })).toThrow(TelfloArgumentError);
  });

  it("keeps the envelope's 404 code for the caller [2.16]", async () => {
    const { api } = apiWith(envelope(404, "configuration_not_found", "Configuration not found"));

    expect(await refusal(api.configurations.get(CONFIGURATION))).toMatchObject({ status: 404, code: "configuration_not_found" });
  });
});

describe("TelfloApi's replies, as the CLI's client has them", () => {
  it("answers undefined for an empty or 204 reply [2.21]", async () => {
    const { api } = apiWith(
      new Response(null, { status: 204 }),
      new Response("", { status: 200, headers: { "content-type": "application/json" } }),
      new Response(null, { status: 200 }),
    );

    expect(await api.flows.list()).toBeUndefined();
    expect(await api.flows.list()).toBeUndefined();
    expect(await api.flows.list()).toBeUndefined();
  });

  it("refuses a 2xx that isn't JSON by its type, even text that parses as JSON [2.20]", async () => {
    const { api } = apiWith(
      new Response("<html>a portal</html>", { status: 200, headers: { "content-type": "text/html" } }),
      new Response('{"items":[],"nextCursor":null}', { status: 200, headers: { "content-type": "text/plain" } }),
    );

    expect(await refusal(api.flows.list())).toMatchObject({ kind: "invalid_reply", message: UNEXPECTED_REPLY_MESSAGE(200) });
    expect(await refusal(api.flows.list())).toMatchObject({ kind: "invalid_reply", message: UNEXPECTED_REPLY_MESSAGE(200) });
  });

  it("cuts an envelope's message at 500 characters [2.16]", async () => {
    const { api } = apiWith(envelope(400, "x", "y".repeat(600)));

    expect(await refusal(api.flows.list())).toMatchObject({ message: `${"y".repeat(500)}…` });
  });

  it("reads a JSON reply that isn't the envelope, or an HTML 404, by its status [2.18]", async () => {
    const { api } = apiWith(json(500, { detail: "another shape" }), new Response("<html>nginx</html>", { status: 404, headers: { "content-type": "text/html" } }));

    expect(await refusal(api.flows.list())).toMatchObject({ status: 500, code: null, message: UNEXPECTED_REPLY_MESSAGE(500) });
    expect(await refusal(api.flows.list())).toMatchObject({ status: 404, code: null, message: UNEXPECTED_REPLY_MESSAGE(404) });
  });

  it("stops a paged list after 100 pages [2.22]", async () => {
    const { api, calls } = apiWith(...Array.from({ length: MAXIMUM_PAGES }, (_, index) => json(200, { items: [index], nextCursor: `c${index}` })));

    const error = await refusal(api.configurations.listAll());

    expect(error).toMatchObject({ kind: "invalid_reply", message: TOO_MANY_PAGES_MESSAGE });
    expect(calls).toHaveLength(MAXIMUM_PAGES);
  });

  it("refuses a page that isn't one, or no reply where a page was asked for [2.23]", async () => {
    const { api } = apiWith(json(200, { nope: true }), new Response(null, { status: 204 }));

    expect(await refusal(api.fleets.listAll())).toMatchObject({ kind: "invalid_reply", message: UNEXPECTED_REPLY_MESSAGE(200) });
    expect(await refusal(api.fleets.listAll())).toMatchObject({ kind: "invalid_reply", message: UNEXPECTED_REPLY_MESSAGE(200) });
  });

  it("answers a run's empty output as no bytes [2.27]", async () => {
    const { api } = apiWith(new Response(null, { status: 200 }));

    expect(await api.testRuns.output("run-1")).toEqual(new Uint8Array(0));
  });
});

describe("the server's release", () => {
  const WHOAMI = { kind: "service_account" };
  const versioned = (status: number, body: unknown, version: string) => json(status, body, { "telflo-version": version });

  function checkedApi(...answers: Parameters<typeof fakeFetch>) {
    const fake = fakeFetch(...answers);
    return { api: createTelfloApi({ baseUrl: SERVER, token: TOKEN, organizationId: ORGANIZATION, fetch: fake.fetch }), calls: fake.calls };
  }

  it("asks /whoami before a first change, then sends it; a later change asks nothing", async () => {
    const { api, calls } = checkedApi(versioned(200, WHOAMI, "0.2.8"), json(201, { id: CONFIGURATION }), json(201, { id: CONFIGURATION }));

    await api.configurations.create({ name: "a", collectorDistribution: "otelcol-contrib" } as never);
    await api.configurations.create({ name: "b", collectorDistribution: "otelcol-contrib" } as never);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${PREFIX}/whoami`,
      `POST ${PREFIX}/configurations`,
      `POST ${PREFIX}/configurations`,
    ]);
    expect(calls[0]?.headers["x-telflo-org"]).toBeUndefined();
  });

  it("asks nothing more when a read already named the release, and never asks before a read or a check that changes nothing", async () => {
    const { api, calls } = checkedApi(
      json(200, { valid: true }),
      versioned(200, { id: CONFIGURATION }, "1.0.0"),
      json(201, { versionNumber: 2 }),
    );

    await api.validation.validate({ yaml: "a: 1\n" } as never);
    await api.configurations.get(CONFIGURATION);
    await api.configurations.createVersion(CONFIGURATION, { yaml: "a: 1\n" });

    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "POST"]);
  });

  it.each([
    ["names no release (before 0.2.8)", undefined, null],
    ["is 0.2.7", "0.2.7", "0.2.7"],
    ["is 0.1.99", "0.1.99", "0.1.99"],
    ["names something that isn't a release", "v0.3.0", null],
  ])("refuses a change, nothing sent, when the server %s", async (_case, header, named) => {
    const { api, calls } = checkedApi(json(200, WHOAMI, header === undefined ? {} : { "telflo-version": header }));

    const error = await refusal(api.configurations.publishVersion(CONFIGURATION, 2));

    expect(error).toBeInstanceOf(TelfloServerVersionError);
    expect(error).toMatchObject({ serverVersion: named, message: SERVER_TOO_OLD_MESSAGE(SERVER, named) });
    expect(calls.map((call) => call.url)).toEqual([`${PREFIX}/whoami`]);
  });

  it.each([MINIMUM_SERVER_VERSION, "0.2.10", "0.3.0", "1.0.0", "dev"])("sends a change to a server of %s", async (version) => {
    const { api, calls } = checkedApi(versioned(200, WHOAMI, version), json(200, { versionNumber: 2 }));

    await api.configurations.publishVersion(CONFIGURATION, 2);

    expect(calls).toHaveLength(2);
  });

  it("says which release and what to do", () => {
    expect(SERVER_TOO_OLD_MESSAGE(SERVER, null)).toBe(
      "https://telflo.example runs a Telflo release older than 0.2.8, which this client needs to make changes: nothing was changed. " +
        "Upgrade the server, or use the CLI or MCP server released with it.",
    );
    expect(SERVER_TOO_OLD_MESSAGE(SERVER, "0.2.7")).toContain("runs Telflo 0.2.7, older than 0.2.8,");
  });

  it("answers a refused /whoami as that refusal, nothing sent, and asks again on the next change", async () => {
    const { api, calls } = checkedApi(
      envelope(401, "invalid_api_token", "Missing or invalid API token"),
      versioned(200, WHOAMI, "0.2.8"),
      json(201, { id: CONFIGURATION }),
    );

    expect(await refusal(api.fleets.create({ name: "f" } as never))).toMatchObject({ status: 401, code: "invalid_api_token" });
    await api.fleets.create({ name: "f" } as never);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([`GET ${PREFIX}/whoami`, `GET ${PREFIX}/whoami`, `POST ${PREFIX}/fleets`]);
  });

  it("keeps the release a 2xx named: a refusal, or a 2xx without the header (an open route's), doesn't unsettle it", async () => {
    const { api, calls } = checkedApi(
      versioned(200, { id: CONFIGURATION }, "0.2.8"),
      versioned(404, { error: { code: "configuration_not_found", message: "Not found." } }, "0.2.7"),
      json(200, { valid: true }),
      json(200, {}),
    );

    await api.configurations.get(CONFIGURATION);
    await refusal(api.configurations.get(CONFIGURATION));
    await api.validation.validateAnonymous({ yaml: "a: 1\n" });
    await api.configurations.publishVersion(CONFIGURATION, 2);

    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "POST", "POST"]);
  });

  it("asks again before each change while the server names no release, refusing each", async () => {
    const { api, calls } = checkedApi(json(200, WHOAMI), json(200, WHOAMI));

    expect(await refusal(api.configurations.publishVersion(CONFIGURATION, 2))).toBeInstanceOf(TelfloServerVersionError);
    expect(await refusal(api.configurations.publishVersion(CONFIGURATION, 2))).toBeInstanceOf(TelfloServerVersionError);

    expect(calls.map((call) => call.url)).toEqual([`${PREFIX}/whoami`, `${PREFIX}/whoami`]);
  });

  it("shares one /whoami between changes sent at once", async () => {
    const { api, calls } = checkedApi(versioned(200, WHOAMI, "0.2.8"), json(200, {}), json(200, {}));

    await Promise.all([api.configurations.publishVersion(CONFIGURATION, 2), api.configurations.publishVersion(CONFIGURATION, 3)]);

    expect(calls.filter((call) => call.url.endsWith("/whoami"))).toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it("sorts every write route as a change, and only the checks that change nothing among the POSTs as reads", () => {
    const changes = Object.entries(TELFLO_API_CHANGES)
      .filter(([, change]) => change)
      .map(([operation]) => operation)
      .sort();
    expect(changes).toEqual([
      "createCollectorGroup",
      "createConfiguration",
      "createConfigurationVersion",
      "createFleet",
      "createInstallCommand",
      "publishConfigurationVersion",
      "queueTestRun",
      "replaceValidationPipelineRules",
      "updateCollectorGroup",
      "updateConfiguration",
      "updateConfigurationVersion",
    ]);
  });
});
