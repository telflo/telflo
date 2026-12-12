import createClient from "openapi-fetch";
import type { operations, paths } from "../generated/openapi.js";
import { printableMessage, TelfloApiError, TelfloArgumentError, TelfloTransportError, UNEXPECTED_REPLY_MESSAGE } from "./errors.js";
import { listAll, PAGE_LIMIT, type Page } from "./paging.js";
import { serializePath } from "./paths.js";
import {
  createTransport,
  DEFAULT_TIMEOUT_MS,
  defaultSleep,
  LONG_TIMEOUT_MS,
  MAXIMUM_BYTES_REPLY_BYTES,
  MAXIMUM_REPLY_BYTES,
  retryAfterSecondsOf,
  type Sleep,
} from "./transport.js";
import { isSupportedServerVersion, SERVER_TOO_OLD_MESSAGE, serverVersionOf, TELFLO_VERSION_HEADER, TelfloServerVersionError } from "./server-version.js";

/*
 * TelfloApi: one method per operation of the public API (`/api/public/v1`),
 * grouped by resource, with no logic: each sends one request and answers its
 * reply's JSON, or throws TelfloApiError (the API refused), TelfloTransportError
 * (no usable reply) or TelfloArgumentError (refused before sending).
 * createTelfloApi implements it on openapi-fetch over the transport
 * (transport.ts); tests of code that uses it pass a mock instead.
 *
 * Headers: `Authorization: Bearer <token>` when there is a token;
 * `X-Telflo-Org` with a personal token's organization on every operation but
 * the ones that act in none (`/health`, `/whoami`, `/orgs`, the anonymous
 * validate); `Accept`; `User-Agent` when one is given.
 *
 * The server's release: a 2xx reply's `Telflo-Version` is kept. Before an
 * operation that changes something (TELFLO_API_CHANGES), the client needs
 * one: with none yet it asks `/whoami` first (one ask for the changes sent
 * at once; a refusal there is that call's error), and a server older than
 * MINIMUM_SERVER_VERSION, or one whose `/whoami` names no release (before
 * 0.2.8), is TelfloServerVersionError, nothing sent.
 */

/** The public API's prefix below the server's origin. */
export const PUBLIC_API_PREFIX = "/api/public/v1";

type JsonOf<Response> = Response extends { content: { "application/json": infer T } } ? T : never;
type SuccessStatus = 200 | 201 | 202;

/** An operation's success reply. */
export type ReplyOf<Op extends keyof operations> = JsonOf<operations[Op]["responses"][Extract<keyof operations[Op]["responses"], SuccessStatus>]>;

/** An operation's JSON request body. */
export type BodyOf<Op extends keyof operations> =
  NonNullable<operations[Op]["requestBody"]> extends { content: { "application/json": infer T } } ? T : never;

/** An item of a paged list's reply. */
type ItemOf<Op extends keyof operations> = ReplyOf<Op> extends Page<infer T> ? T : never;

export interface HealthApi {
  get(): Promise<ReplyOf<"getHealth">>;
}

export interface SessionApi {
  /** Who the token is: a person's (with its organizations) or a service account's. */
  whoami(): Promise<ReplyOf<"getWhoAmI">>;
}

export interface OrganizationsApi {
  list(): Promise<ReplyOf<"listOrganizations">>;
}

export interface ConfigurationsApi {
  list(query?: { cursor?: string; limit?: number }): Promise<ReplyOf<"listConfigurations">>;
  /** Every page of `list`. */
  listAll(): Promise<ItemOf<"listConfigurations">[]>;
  create(body: BodyOf<"createConfiguration">): Promise<ReplyOf<"createConfiguration">>;
  get(configurationId: string): Promise<ReplyOf<"getConfiguration">>;
  update(configurationId: string, body: BodyOf<"updateConfiguration">): Promise<ReplyOf<"updateConfiguration">>;
  /** Every version, highest first; with `status`, only the drafts or only the published ones. */
  listVersions(configurationId: string, query?: { status?: "draft" | "published" }): Promise<ReplyOf<"listConfigurationVersions">>;
  /** The next version, from the latest; the API validates it unless `validate` is false. */
  createVersion(
    configurationId: string,
    body: BodyOf<"createConfigurationVersion">,
    query?: { validate?: boolean },
  ): Promise<ReplyOf<"createConfigurationVersion">>;
  getVersion(configurationId: string, versionNumber: number): Promise<ReplyOf<"getConfigurationVersion">>;
  updateVersion(
    configurationId: string,
    versionNumber: number,
    body: BodyOf<"updateConfigurationVersion">,
    query?: { validate?: boolean },
  ): Promise<ReplyOf<"updateConfigurationVersion">>;
  publishVersion(configurationId: string, versionNumber: number): Promise<ReplyOf<"publishConfigurationVersion">>;
}

export interface ValidationPipelinesApi {
  list(configurationId: string, versionNumber: number): Promise<ReplyOf<"listValidationPipelines">>;
  /** The API-owned rules of the pipeline `pipeline` (`logs/otlp`), replaced. */
  replaceRules(
    configurationId: string,
    versionNumber: number,
    pipeline: string,
    body: BodyOf<"replaceValidationPipelineRules">,
  ): Promise<ReplyOf<"replaceValidationPipelineRules">>;
}

export interface ValidationApi {
  validate(body: BodyOf<"validate">): Promise<ReplyOf<"validate">>;
  /** The open validate: no token needed. */
  validateAnonymous(body: BodyOf<"validateAnonymous">): Promise<ReplyOf<"validateAnonymous">>;
}

export interface OttlApi {
  lint(body: BodyOf<"lintOttl">): Promise<ReplyOf<"lintOttl">>;
}

export interface FleetsApi {
  list(query?: { cursor?: string; limit?: number }): Promise<ReplyOf<"listFleets">>;
  /** Every page of `list`. */
  listAll(): Promise<ItemOf<"listFleets">[]>;
  get(fleetId: string): Promise<ReplyOf<"getFleet">>;
  create(body: BodyOf<"createFleet">): Promise<ReplyOf<"createFleet">>;
  /** A ready install command, made each time: its reply holds the fleet's credentials. */
  createInstallCommand(fleetId: string, body: BodyOf<"createInstallCommand">): Promise<ReplyOf<"createInstallCommand">>;
  listGroups(fleetId: string): Promise<ReplyOf<"listCollectorGroups">>;
  createGroup(fleetId: string, body: BodyOf<"createCollectorGroup">): Promise<ReplyOf<"createCollectorGroup">>;
  getGroup(fleetId: string, groupId: string): Promise<ReplyOf<"getCollectorGroup">>;
  updateGroup(fleetId: string, groupId: string, body: BodyOf<"updateCollectorGroup">): Promise<ReplyOf<"updateCollectorGroup">>;
}

export interface FlowsApi {
  list(): Promise<ReplyOf<"listFlows">>;
  get(slug: string): Promise<ReplyOf<"getFlow">>;
}

export interface TestRunsApi {
  queue(body: BodyOf<"queueTestRun">): Promise<ReplyOf<"queueTestRun">>;
  get(runId: string): Promise<ReplyOf<"getTestRun">>;
  /** The run's output, byte for byte. */
  output(runId: string): Promise<Uint8Array>;
}

export interface TelfloApi {
  health: HealthApi;
  session: SessionApi;
  organizations: OrganizationsApi;
  configurations: ConfigurationsApi;
  validationPipelines: ValidationPipelinesApi;
  validation: ValidationApi;
  ottl: OttlApi;
  fleets: FleetsApi;
  flows: FlowsApi;
  testRuns: TestRunsApi;
}

/**
 * Each operation of the OpenAPI document, by its `operationId`, and the
 * method that sends it. The compiler holds it to the generated operations;
 * a test holds it to the document and to createTelfloApi's methods.
 */
export const TELFLO_API_OPERATIONS = {
  getHealth: ["health", "get"],
  getWhoAmI: ["session", "whoami"],
  listOrganizations: ["organizations", "list"],
  listConfigurations: ["configurations", "list"],
  createConfiguration: ["configurations", "create"],
  getConfiguration: ["configurations", "get"],
  updateConfiguration: ["configurations", "update"],
  listConfigurationVersions: ["configurations", "listVersions"],
  createConfigurationVersion: ["configurations", "createVersion"],
  getConfigurationVersion: ["configurations", "getVersion"],
  updateConfigurationVersion: ["configurations", "updateVersion"],
  publishConfigurationVersion: ["configurations", "publishVersion"],
  listValidationPipelines: ["validationPipelines", "list"],
  replaceValidationPipelineRules: ["validationPipelines", "replaceRules"],
  validate: ["validation", "validate"],
  validateAnonymous: ["validation", "validateAnonymous"],
  lintOttl: ["ottl", "lint"],
  listFleets: ["fleets", "list"],
  getFleet: ["fleets", "get"],
  createFleet: ["fleets", "create"],
  createInstallCommand: ["fleets", "createInstallCommand"],
  listCollectorGroups: ["fleets", "listGroups"],
  createCollectorGroup: ["fleets", "createGroup"],
  getCollectorGroup: ["fleets", "getGroup"],
  updateCollectorGroup: ["fleets", "updateGroup"],
  listFlows: ["flows", "list"],
  getFlow: ["flows", "get"],
  queueTestRun: ["testRuns", "queue"],
  getTestRun: ["testRuns", "get"],
  getTestRunOutput: ["testRuns", "output"],
} as const satisfies { [Op in keyof operations]: readonly [keyof TelfloApi, string] };

/**
 * Whether each operation changes something on the server, and so needs a
 * server of MINIMUM_SERVER_VERSION or newer. The compiler holds it to the
 * generated operations, so a new one is sorted here. A check that changes
 * nothing (validate, lint) is a read, though it is a POST.
 */
export const TELFLO_API_CHANGES = {
  getHealth: false,
  getWhoAmI: false,
  listOrganizations: false,
  listConfigurations: false,
  createConfiguration: true,
  getConfiguration: false,
  updateConfiguration: true,
  listConfigurationVersions: false,
  createConfigurationVersion: true,
  getConfigurationVersion: false,
  updateConfigurationVersion: true,
  publishConfigurationVersion: true,
  listValidationPipelines: false,
  replaceValidationPipelineRules: true,
  validate: false,
  validateAnonymous: false,
  lintOttl: false,
  listFleets: false,
  getFleet: false,
  createFleet: true,
  createInstallCommand: true,
  listCollectorGroups: false,
  createCollectorGroup: true,
  getCollectorGroup: false,
  updateCollectorGroup: true,
  listFlows: false,
  getFlow: false,
  queueTestRun: true,
  getTestRun: false,
  getTestRunOutput: false,
} as const satisfies { [Op in keyof operations]: boolean };

export interface TelfloApiOptions {
  /** The server's origin, such as `https://telflo.example.com`. */
  baseUrl: string;
  /** A `tf_` token; none for a client of the open operations only. */
  token?: string | undefined;
  /** A personal token's organization, for `X-Telflo-Org`; none for a service account's token. */
  organizationId?: string | (() => Promise<string | undefined>) | undefined;
  /** Sent as `User-Agent` (where the runtime lets a request set it). */
  userAgent?: string | undefined;
  fetch?: typeof fetch | undefined;
  /** Waits after a 429 (a test's fake clock). */
  sleep?: Sleep | undefined;
  /** Hears each wait after a 429, in seconds, before it begins. */
  onRateLimitWait?: ((seconds: number) => void) | undefined;
  /** Cancels every request and wait. */
  signal?: AbortSignal | undefined;
  /**
   * False: send a change without checking the server's release (a test of
   * the requests themselves). True by default.
   */
  checkServerVersion?: boolean | undefined;
}

export const INVALID_BASE_URL_MESSAGE = "The server must be an http or https origin, such as https://telflo.example.com.";
export const TOO_LARGE_MESSAGE = "The request is larger than the server accepts.";
export const BAD_GATEWAY_MESSAGE = "The server couldn't be reached (502).";
export const GATEWAY_TIMEOUT_MESSAGE = "The server took too long (504).";
export const RATE_LIMITED_MESSAGE = (seconds: number): string => `Rate limited: try again in ${seconds} s.`;

/** The operations that act in no organization: no `X-Telflo-Org`, so an organization the person has left can't refuse them. */
const WITHOUT_ORGANIZATION = new Set<keyof operations>(["getHealth", "getWhoAmI", "listOrganizations", "validateAnonymous", "listFlows", "getFlow"]);

function isEnvelope(value: unknown): value is { error: { code: string; message: string; details?: unknown } } {
  if (typeof value !== "object" || value === null) return false;
  const error = (value as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === "string" && typeof message === "string";
}

/** A refusal's error: the envelope's words when the reply is one, else the status's. */
export function refusalOf(response: Response, error: unknown): TelfloApiError {
  const status = response.status;
  const retryAfter = status === 429 ? retryAfterSecondsOf(response.headers.get("retry-after")) : undefined;
  // A 429 that kept refusing after its retries: `rate_limited` and the wait, in the client's words, whatever the reply said.
  if (status === 429 && retryAfter !== undefined) return new TelfloApiError(status, "rate_limited", RATE_LIMITED_MESSAGE(retryAfter), undefined, retryAfter);
  if (isEnvelope(error)) {
    return new TelfloApiError(status, error.error.code, printableMessage(error.error.message), error.error.details, retryAfter);
  }
  if (status === 413) return new TelfloApiError(status, null, TOO_LARGE_MESSAGE);
  if (status === 502) return new TelfloApiError(status, null, BAD_GATEWAY_MESSAGE);
  if (status === 504) return new TelfloApiError(status, null, GATEWAY_TIMEOUT_MESSAGE);
  return new TelfloApiError(status, null, UNEXPECTED_REPLY_MESSAGE(status));
}

/** The origin, its trailing slash dropped; anything but http(s) refused. */
function originOf(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TelfloArgumentError(INVALID_BASE_URL_MESSAGE);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new TelfloArgumentError(INVALID_BASE_URL_MESSAGE);
  return url.origin;
}

export function createTelfloApi(options: TelfloApiOptions): TelfloApi {
  const origin = originOf(options.baseUrl);
  // The release the last 2xx reply with the header named (null: one this client can't read); undefined before one.
  let serverVersion: string | null | undefined;
  const transportOptions = {
    origin,
    fetch: options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args)),
    sleep: options.sleep ?? defaultSleep,
    onRateLimitWait: options.onRateLimitWait,
    onReply: (response: Response) => {
      // Only a reply that has the header: an open route's (no token) has none, even from a current server.
      const header = response.headers.get(TELFLO_VERSION_HEADER);
      if (response.ok && header !== null) serverVersion = serverVersionOf(header);
    },
    signal: options.signal,
  };
  const standard = createTransport(transportOptions, { timeoutMs: DEFAULT_TIMEOUT_MS, maximumBytes: MAXIMUM_REPLY_BYTES });
  const long = createTransport(transportOptions, { timeoutMs: LONG_TIMEOUT_MS, maximumBytes: MAXIMUM_REPLY_BYTES });
  const longBytes = createTransport(transportOptions, { timeoutMs: LONG_TIMEOUT_MS, maximumBytes: MAXIMUM_BYTES_REPLY_BYTES });
  const client = createClient<paths>({ baseUrl: `${origin}${PUBLIC_API_PREFIX}`, fetch: standard, pathSerializer: serializePath });

  const organizationOf = async (): Promise<string | undefined> =>
    typeof options.organizationId === "function" ? await options.organizationId() : options.organizationId;

  // The one /whoami asked for the server's release while none is known; forgotten when it fails.
  let asking: Promise<unknown> | undefined;

  /** A change's check: the server's release, asked of /whoami when no reply named one yet; too old (or none) refused. */
  async function requireSupportedServer(): Promise<void> {
    if (serverVersion === undefined) {
      // Assigned before its first await, so requests at once share the one ask.
      const ask = (asking ??= (async () => json(client.GET("/whoami", { headers: await headersFor("getWhoAmI") })))());
      try {
        await ask;
      } finally {
        if (asking === ask) asking = undefined;
      }
    }
    const version = serverVersion ?? null;
    if (!isSupportedServerVersion(version)) throw new TelfloServerVersionError(version, SERVER_TOO_OLD_MESSAGE(origin, version));
  }

  /** The headers of one operation; a change's after its server check. */
  async function headersFor(operation: keyof operations, accept = "application/json"): Promise<Record<string, string>> {
    if (TELFLO_API_CHANGES[operation] && options.checkServerVersion !== false) await requireSupportedServer();
    const headers: Record<string, string> = { accept };
    if (options.userAgent !== undefined) headers["user-agent"] = options.userAgent;
    if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
    if (!WITHOUT_ORGANIZATION.has(operation)) {
      const organizationId = await organizationOf();
      if (organizationId !== undefined) headers["x-telflo-org"] = organizationId;
    }
    return headers;
  }

  /**
   * A JSON operation's reply, or its error. Typed by the method's own
   * signature (ReplyOf, from the generated operations): openapi-fetch's view
   * of the same type drops a field whose schema is only `null`. An empty or
   * 204 reply answers `undefined`, as the CLI's client does (no operation
   * answers one today); a 2xx with a body that isn't JSON is `invalid_reply`.
   */
  async function json<R>(call: Promise<{ data?: unknown; error?: unknown; response: Response }>): Promise<R> {
    let reply: { data?: unknown; error?: unknown; response: Response };
    try {
      reply = await call;
    } catch (error) {
      // openapi-fetch's JSON.parse of a 2xx that isn't JSON.
      if (error instanceof SyntaxError) throw new TelfloTransportError("invalid_reply", UNEXPECTED_REPLY_MESSAGE(200), 200);
      throw error;
    }
    if (!reply.response.ok) throw refusalOf(reply.response, reply.error);
    if (reply.data === undefined) return undefined as R;
    if (!(reply.response.headers.get("content-type") ?? "").toLowerCase().includes("json")) {
      throw new TelfloTransportError("invalid_reply", UNEXPECTED_REPLY_MESSAGE(reply.response.status), reply.response.status);
    }
    return reply.data as R;
  }

  const configurationPath = (configurationId: string) => ({ configurationId });
  // A path parameter is text to openapi-fetch; the number is written as the API reads it.
  const versionPath = (configurationId: string, versionNumber: number) => ({ configurationId, versionNumber: String(versionNumber) });

  const configurations: ConfigurationsApi = {
    async list(query = {}) {
      return json(client.GET("/configurations", { params: { query }, headers: await headersFor("listConfigurations") }));
    },
    async listAll() {
      return listAll((cursor) => configurations.list({ limit: PAGE_LIMIT, ...(cursor === undefined ? {} : { cursor }) }));
    },
    async create(body) {
      return json(client.POST("/configurations", { body, headers: await headersFor("createConfiguration") }));
    },
    async get(configurationId) {
      return json(
        client.GET("/configurations/{configurationId}", {
          params: { path: configurationPath(configurationId) },
          headers: await headersFor("getConfiguration"),
        }),
      );
    },
    async update(configurationId, body) {
      return json(
        client.PATCH("/configurations/{configurationId}", {
          params: { path: configurationPath(configurationId) },
          body,
          headers: await headersFor("updateConfiguration"),
        }),
      );
    },
    async listVersions(configurationId, query = {}) {
      return json(
        client.GET("/configurations/{configurationId}/versions", {
          params: { path: configurationPath(configurationId), query: query.status === undefined ? {} : { status: query.status } },
          headers: await headersFor("listConfigurationVersions"),
        }),
      );
    },
    async createVersion(configurationId, body, query = {}) {
      return json(
        client.POST("/configurations/{configurationId}/versions", {
          params: {
            path: configurationPath(configurationId),
            query: query.validate === undefined ? {} : { validate: query.validate ? "true" : "false" },
          },
          body,
          headers: await headersFor("createConfigurationVersion"),
        }),
      );
    },
    async getVersion(configurationId, versionNumber) {
      return json(
        client.GET("/configurations/{configurationId}/versions/{versionNumber}", {
          params: { path: versionPath(configurationId, versionNumber) },
          headers: await headersFor("getConfigurationVersion"),
        }),
      );
    },
    async updateVersion(configurationId, versionNumber, body, query = {}) {
      return json(
        client.PATCH("/configurations/{configurationId}/versions/{versionNumber}", {
          params: {
            path: versionPath(configurationId, versionNumber),
            query: query.validate === undefined ? {} : { validate: query.validate ? "true" : "false" },
          },
          body,
          headers: await headersFor("updateConfigurationVersion"),
        }),
      );
    },
    async publishVersion(configurationId, versionNumber) {
      return json(
        client.POST("/configurations/{configurationId}/versions/{versionNumber}/publish", {
          params: { path: versionPath(configurationId, versionNumber) },
          headers: await headersFor("publishConfigurationVersion"),
        }),
      );
    },
  };

  const fleets: FleetsApi = {
    async list(query = {}) {
      return json(client.GET("/fleets", { params: { query }, headers: await headersFor("listFleets") }));
    },
    async listAll() {
      return listAll((cursor) => fleets.list({ limit: PAGE_LIMIT, ...(cursor === undefined ? {} : { cursor }) }));
    },
    async get(fleetId) {
      return json(client.GET("/fleets/{fleetId}", { params: { path: { fleetId } }, headers: await headersFor("getFleet") }));
    },
    async create(body) {
      return json(client.POST("/fleets", { body, headers: await headersFor("createFleet") }));
    },
    async createInstallCommand(fleetId, body) {
      return json(
        client.POST("/fleets/{fleetId}/install-commands", {
          params: { path: { fleetId } },
          body,
          headers: await headersFor("createInstallCommand"),
        }),
      );
    },
    async listGroups(fleetId) {
      return json(
        client.GET("/fleets/{fleetId}/groups", { params: { path: { fleetId } }, headers: await headersFor("listCollectorGroups") }),
      );
    },
    async createGroup(fleetId, body) {
      return json(
        client.POST("/fleets/{fleetId}/groups", {
          params: { path: { fleetId } },
          body,
          headers: await headersFor("createCollectorGroup"),
        }),
      );
    },
    async getGroup(fleetId, groupId) {
      return json(
        client.GET("/fleets/{fleetId}/groups/{groupId}", {
          params: { path: { fleetId, groupId } },
          headers: await headersFor("getCollectorGroup"),
        }),
      );
    },
    async updateGroup(fleetId, groupId, body) {
      return json(
        client.PATCH("/fleets/{fleetId}/groups/{groupId}", {
          params: { path: { fleetId, groupId } },
          body,
          headers: await headersFor("updateCollectorGroup"),
        }),
      );
    },
  };

  return {
    health: {
      async get() {
        return json(client.GET("/health", { headers: await headersFor("getHealth") }));
      },
    },
    session: {
      async whoami() {
        return json(client.GET("/whoami", { headers: await headersFor("getWhoAmI") }));
      },
    },
    organizations: {
      async list() {
        return json(client.GET("/orgs", { headers: await headersFor("listOrganizations") }));
      },
    },
    configurations,
    validationPipelines: {
      async list(configurationId, versionNumber) {
        return json(
          client.GET("/configurations/{configurationId}/versions/{versionNumber}/validation-pipelines", {
            params: { path: versionPath(configurationId, versionNumber) },
            headers: await headersFor("listValidationPipelines"),
          }),
        );
      },
      async replaceRules(configurationId, versionNumber, pipeline, body) {
        return json(
          client.PUT("/configurations/{configurationId}/versions/{versionNumber}/validation-pipelines/{pipeline}", {
            params: { path: { ...versionPath(configurationId, versionNumber), pipeline } },
            body,
            headers: await headersFor("replaceValidationPipelineRules"),
          }),
        );
      },
    },
    validation: {
      async validate(body) {
        return json(client.POST("/validate", { body, headers: await headersFor("validate") }));
      },
      async validateAnonymous(body) {
        return json(client.POST("/validate/anonymous", { body, headers: await headersFor("validateAnonymous") }));
      },
    },
    ottl: {
      async lint(body) {
        return json(client.POST("/ottl/lint", { body, headers: await headersFor("lintOttl") }));
      },
    },
    fleets,
    flows: {
      async list() {
        return json(client.GET("/flows", { headers: await headersFor("listFlows") }));
      },
      async get(slug) {
        return json(client.GET("/flows/{slug}", { params: { path: { slug } }, headers: await headersFor("getFlow") }));
      },
    },
    testRuns: {
      async queue(body) {
        return json(client.POST("/test-runs", { body, headers: await headersFor("queueTestRun"), fetch: long }));
      },
      async get(runId) {
        return json(client.GET("/test-runs/{runId}", { params: { path: { runId } }, headers: await headersFor("getTestRun") }));
      },
      async output(runId) {
        const reply = await client.GET("/test-runs/{runId}/output", {
          params: { path: { runId } },
          headers: await headersFor("getTestRunOutput", "text/plain, application/json"),
          parseAs: "arrayBuffer",
          fetch: longBytes,
        });
        if (!reply.response.ok) throw refusalOf(reply.response, reply.error);
        return new Uint8Array(reply.data ?? new ArrayBuffer(0));
      },
    },
  };
}
