import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { TelfloApiError, TelfloArgumentError, TelfloTransportError } from "./errors.js";
import { envelope, fakeFetch, json } from "./fake-fetch.test-helper.js";
import { REPEATED_CURSOR_MESSAGE } from "./paging.js";
import { createTelfloApi, TELFLO_API_OPERATIONS, type TelfloApi } from "./telflo-api.js";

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

  it("has a method for every operationId in the OpenAPI document, and none for an operation it doesn't have", () => {
    expect(Object.keys(TELFLO_API_OPERATIONS).sort()).toEqual([...operationIds].sort());
    const api = createTelfloApi({ baseUrl: SERVER, fetch: fakeFetch().fetch });
    for (const [operationId, [resource, method]] of Object.entries(TELFLO_API_OPERATIONS)) {
      const group = api[resource] as unknown as Record<string, unknown>;
      expect(typeof group[method], operationId).toBe("function");
    }
  });
});

describe("TelfloApi's requests", () => {
  it("sends the token, the organization, Accept and User-Agent, and follows no redirect", async () => {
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
  ])("sends no X-Telflo-Org on %s, which acts in no organization", async (_path, call, answer) => {
    const { api, calls } = apiWith(answer);

    await call(api);

    expect(calls[0]?.headers["x-telflo-org"]).toBeUndefined();
  });

  it("asks a function for the organization on each request, and sends none when it answers none", async () => {
    const organizationId = vi.fn(async () => undefined as string | undefined);
    const fake = fakeFetch(json(200, { id: CONFIGURATION }));
    const api = createTelfloApi({ baseUrl: SERVER, token: TOKEN, organizationId, fetch: fake.fetch });

    await api.configurations.get(CONFIGURATION);

    expect(organizationId).toHaveBeenCalledTimes(1);
    expect(fake.calls[0]?.headers["x-telflo-org"]).toBeUndefined();
  });

  it("sends no Authorization without a token", async () => {
    const fake = fakeFetch(json(200, { valid: true }));
    const api = createTelfloApi({ baseUrl: SERVER, fetch: fake.fetch });

    await api.validation.validateAnonymous({ yaml: "receivers: {}\n" });

    expect(fake.calls[0]?.headers.authorization).toBeUndefined();
  });

  it("sends a body as JSON, and the version's number and ?validate in the path and query", async () => {
    const { api, calls } = apiWith(json(200, { versionNumber: 3 }));

    await api.configurations.updateVersion(CONFIGURATION, 3, { yaml: "receivers: {}\n" }, { validate: true });

    expect(calls[0]).toMatchObject({
      method: "PATCH",
      url: `${PREFIX}/configurations/${CONFIGURATION}/versions/3?validate=true`,
      body: JSON.stringify({ yaml: "receivers: {}\n" }),
    });
    expect(calls[0]?.headers["content-type"]).toContain("application/json");
  });

  it("keeps a pipeline name's / and encodes the rest of it", async () => {
    const { api, calls } = apiWith(json(200, { pipeline: "logs/a b" }));

    await api.validationPipelines.replaceRules(CONFIGURATION, 1, "logs/a b", { signal: "logs", rules: [] });

    expect(calls[0]?.url).toBe(`${PREFIX}/configurations/${CONFIGURATION}/versions/1/validation-pipelines/logs/a%20b`);
  });

  it.each([".", ".."])("refuses an id of %s before any request: a URL would resolve it away", async (id) => {
    const { api, calls } = apiWith();

    expect(await refusal(api.configurations.get(id))).toBeInstanceOf(TelfloArgumentError);
    expect(
      await refusal(api.validationPipelines.replaceRules(CONFIGURATION, 1, `logs/${id}`, { signal: "logs", rules: [] })),
    ).toBeInstanceOf(TelfloArgumentError);
    expect(calls).toEqual([]);
  });

  it("encodes an id's reserved characters", async () => {
    const { api, calls } = apiWith(json(200, { slug: "a/b" }));

    await api.flows.get("a/b?c");

    expect(calls[0]?.url).toBe(`${PREFIX}/flows/a%2Fb%3Fc`);
  });

  it("follows every page of a paged list, 100 at a time, and stops on a cursor answered twice", async () => {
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

  it("answers a run's output as its bytes, exactly", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0xff, 0x0a]);
    const { api, calls } = apiWith(new Response(bytes, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } }));

    expect(await api.testRuns.output("run-1")).toEqual(bytes);
    expect(calls[0]?.headers.accept).toBe("text/plain, application/json");
  });
});

describe("TelfloApi's refusals", () => {
  it("throws the error envelope's code, words and details, its control characters flattened", async () => {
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
  ])("answers a %i that isn't the envelope in the client's words, never the reply's body", async (status, message) => {
    const { api } = apiWith(new Response("<html>secret</html>", { status, headers: { "content-type": "text/html" } }));

    const error = await refusal(api.fleets.list());

    expect(error).toMatchObject({ status, code: null, message });
  });

  it("answers a 2xx that isn't JSON as invalid_reply", async () => {
    const { api } = apiWith(new Response("not json", { status: 200, headers: { "content-type": "application/json" } }));

    const error = await refusal(api.flows.list());

    expect(error).toBeInstanceOf(TelfloTransportError);
    expect(error).toMatchObject({ kind: "invalid_reply" });
  });

  it("refuses a base URL that isn't http or https", () => {
    expect(() => createTelfloApi({ baseUrl: "ftp://telflo.example" })).toThrow(TelfloArgumentError);
    expect(() => createTelfloApi({ baseUrl: "not a url" })).toThrow(TelfloArgumentError);
  });

  it("keeps the envelope's 404 code for the caller", async () => {
    const { api } = apiWith(envelope(404, "configuration_not_found", "Configuration not found"));

    expect(await refusal(api.configurations.get(CONFIGURATION))).toMatchObject({ status: 404, code: "configuration_not_found" });
  });
});
