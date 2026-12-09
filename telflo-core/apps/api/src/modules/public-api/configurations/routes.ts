import {
  ErrorResponseSchema,
  PublicConfigurationSchema,
  PublicConfigurationsPageSchema,
  PublicConfigurationVersionSchema,
  PublicConfigurationVersionsSchema,
  PublicCreateConfigurationRequestSchema,
  PublicCreateConfigurationVersionQuerySchema,
  PublicCreateConfigurationVersionRequestSchema,
  PublicListConfigurationsQuerySchema,
  PublicListConfigurationVersionsQuerySchema,
  PublicUpdateConfigurationRequestSchema,
  PublicUpdateConfigurationVersionQuerySchema,
  PublicUpdateConfigurationVersionRequestSchema,
  PublicVersionNumberSchema,
  type PublicConfiguration,
  type PublicConfigurationVersion,
  type PublicConfigurationVersionSummary,
} from "@telflo/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { AppError } from "../../../errors.js";
import { entityTagOf, parseIfMatch } from "../../../http/entity-tags.js";
import { decodeCursor } from "../../configurations/cursor.js";
import { invalidCursor } from "../../fleets/errors.js";
import type {
  ConfigurationVersion,
  ConfigurationVersionSummary,
} from "../../configurations/repositories/configuration-version-repository.js";
import type { ConfigurationWithFacts } from "../../configurations/service.js";
import { apiActorOf } from "../actor.js";
import type { PublicApiArea } from "../area.js";
import { PUBLIC_API_PREFIX } from "../route-guard.js";

/*
 * The public surface's configurations, their versions and publishing,
 * registered into the `/api/public/v1` plugin (routes.ts), so each runs the
 * token check, the per-token limit and its access check before anything
 * else. Each goes through the configurations' shared services as the
 * token's user in its organization (`apiActorOf`), so it sees what that
 * user may see: published configurations and the user's own drafts, never
 * another member's. Versions are addressed by number (`versionIdOf`). Ids
 * are plain strings, put through `canonicalIdOf` by the service, so a
 * malformed one is the resource's 404; a version number that isn't a plain
 * positive integer is 400. Its OpenAPI fragment is
 * `openapi/configurations.yaml`.
 *
 * A configuration's reply is its own data: its numbers of its latest and
 * latest published versions, never a version's YAML or collector, which
 * are the version's. Every reply of one configuration or one version
 * carries its `ETag` (http/entity-tags.ts), and its writes take `If-Match`:
 * a stale tag is 412 `precondition_failed`, nothing written; none sent, the
 * write is unchecked. A create's 201 carries `Location`, a path under
 * `/api/public/v1`. The rules (validating, the tags' check, the races) are
 * the services'; a handler parses, calls and answers.
 *
 * The YAML and a label go only into a reply's body, never a log line, an
 * error's message or an audit row; a name and a description likewise, but
 * for the services' own audit rows, which record them by design
 * (`configuration.created` the name, `configuration.updated` the changed
 * fields' `{ from, to }`). Every reply is `no-store`: it holds the
 * organization's configuration text.
 */

const NO_STORE = "no-store";

/**
 * The configuration and version writes' body limit: the gateway's on the
 * same paths. 262,144 characters of YAML are at most 1.5 MiB once JSON
 * escapes them; the public surface carries no graph.
 */
const CONTENT_BODY_LIMIT = 2 * 1024 * 1024;

/** Any string: the service answers one that isn't a canonical UUID with 404 configuration_not_found. */
const ConfigurationParamsSchema = z.object({ configurationId: z.string() });

/** And a version's number, a plain positive integer, else 400. */
const VersionParamsSchema = z.object({ configurationId: z.string(), versionNumber: PublicVersionNumberSchema });

/** Every route's refusals: the token's 401, a personal token's organization (400, 403), the 404s and the per-token limit. */
const readErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  429: ErrorResponseSchema,
};

/** The list's: no resource to miss, so no 404. */
const listErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  429: ErrorResponseSchema,
};

/** A write's: a read token's 403 among them, and a body over the limit. */
const writeErrorResponses = { ...readErrorResponses, 413: ErrorResponseSchema };

/** A write that takes `If-Match`: a stale tag is 412. */
const conditionalWriteErrorResponses = { ...writeErrorResponses, 412: ErrorResponseSchema };

/** The append: 409 for a latest changed while validating, 422 invalid, 503 when it couldn't be checked. */
const appendErrorResponses = { ...writeErrorResponses, 409: ErrorResponseSchema, 422: ErrorResponseSchema, 503: ErrorResponseSchema };

/** A version's PATCH: 409 for a published or changed version, 412, and with `?validate=true` 422 and 503. */
const versionPatchErrorResponses = {
  ...conditionalWriteErrorResponses,
  409: ErrorResponseSchema,
  422: ErrorResponseSchema,
  503: ErrorResponseSchema,
};

/** A publish: 409 for an empty or changed version, 412, 413 for a body over the limit (the document's), 503 when the opamp-server can't take it. */
const publishErrorResponses = { ...conditionalWriteErrorResponses, 409: ErrorResponseSchema, 503: ErrorResponseSchema };

/**
 * A `cursor` the list couldn't have made: the public surface's one bad
 * cursor, the fleets lists' 400 with its details
 * `[{ path: ["cursor"], message }]`. The browser's list keeps its own.
 */
function assertListCursor(cursor: string | undefined): void {
  if (cursor === undefined) return;
  try {
    decodeCursor(cursor);
  } catch (error) {
    if (error instanceof AppError) throw invalidCursor();
    throw error;
  }
}

/** A request's `If-Match`, for the services; undefined when it sent none. */
function ifMatchOf(request: FastifyRequest) {
  return parseIfMatch(request.headers["if-match"]);
}

/** A reply of one resource: `no-store`, and its tag. */
function oneResource(reply: FastifyReply, updatedAt: Date): FastifyReply {
  return reply.header("cache-control", NO_STORE).header("etag", entityTagOf(updatedAt));
}

const configurationLocation = (configurationId: string) => `${PUBLIC_API_PREFIX}/configurations/${configurationId}`;

function toPublicConfiguration({ configuration, facts }: ConfigurationWithFacts, organizationId: string): PublicConfiguration {
  return {
    id: configuration.id,
    name: configuration.name,
    description: configuration.description,
    organizationId,
    updatedAt: configuration.updatedAt.toISOString(),
    latestVersionNumber: facts.latestVersionNumber,
    latestPublishedVersionNumber: facts.publishedVersionNumber,
  };
}

function toPublicVersionSummary(version: ConfigurationVersionSummary): PublicConfigurationVersionSummary {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    status: version.publishedAt === null ? "draft" : "published",
    label: version.label,
    distribution: version.collectorDistribution,
    collectorVersion: version.collectorVersion,
    createdAt: version.createdAt.toISOString(),
    publishedAt: version.publishedAt === null ? null : version.publishedAt.toISOString(),
  };
}

function toPublicVersion(version: ConfigurationVersion): PublicConfigurationVersion {
  return { ...toPublicVersionSummary(version), configurationId: version.configurationId, yaml: version.yamlContent };
}

export const registerConfigurationPublicRoutes: PublicApiArea = (api, { deps }) => {
  const { service, publishing } = deps.services.configurations;
  const typed = api.withTypeProvider<ZodTypeProvider>();

  // A page of what the token's user can see, most recently updated first (the
  // browser list's cursor), each with its latest and latest published
  // versions' numbers, read by one statement.
  typed.get(
    "/configurations",
    {
      config: { access: "read" },
      schema: {
        querystring: PublicListConfigurationsQuerySchema,
        response: { 200: PublicConfigurationsPageSchema, ...listErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      assertListCursor(request.query.cursor);
      const page = await service.listWithFacts(actor, organizationId, request.query);
      return reply.header("cache-control", NO_STORE).send({
        items: page.items.map((item) => toPublicConfiguration(item, organizationId)),
        nextCursor: page.nextCursor,
      });
    },
  );

  // The configuration and its version 1 in one transaction (the service's
  // create), holding the text as given, unchecked, with an empty graph, at
  // the distribution named or the catalog's default.
  typed.post(
    "/configurations",
    {
      config: { access: "write" },
      bodyLimit: CONTENT_BODY_LIMIT,
      schema: {
        body: PublicCreateConfigurationRequestSchema,
        response: { 201: PublicConfigurationSchema, ...writeErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const { name, yaml, distribution } = request.body;
      const created = await service.create(actor, organizationId, {
        name,
        description: "",
        ...(distribution !== undefined && { collectorDistribution: distribution }),
        content: { yamlContent: yaml, nodes: [], edges: [], pipelines: [] },
      });
      const read = await service.getWithFacts(actor, organizationId, created.id);
      return oneResource(reply.status(201), read.configuration.updatedAt)
        .header("location", configurationLocation(created.id))
        .send(toPublicConfiguration(read, organizationId));
    },
  );

  // One configuration, with its latest versions' numbers.
  typed.get(
    "/configurations/:configurationId",
    {
      config: { access: "read" },
      schema: {
        params: ConfigurationParamsSchema,
        response: { 200: PublicConfigurationSchema, ...readErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const read = await service.getWithFacts(actor, organizationId, request.params.configurationId);
      return oneResource(reply, read.configuration.updatedAt).send(toPublicConfiguration(read, organizationId));
    },
  );

  // The name, the description (null clears it), both or neither; with
  // `If-Match`, only over the configuration as the caller read it.
  typed.patch(
    "/configurations/:configurationId",
    {
      config: { access: "write" },
      schema: {
        params: ConfigurationParamsSchema,
        body: PublicUpdateConfigurationRequestSchema,
        response: { 200: PublicConfigurationSchema, ...conditionalWriteErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const { name, description } = request.body;
      const ifMatch = ifMatchOf(request);
      const updated = await service.update(
        actor,
        organizationId,
        request.params.configurationId,
        { ...(name !== undefined && { name }), ...(description !== undefined && { description }) },
        ifMatch === undefined ? {} : { ifMatch },
      );
      const read = await service.getWithFacts(actor, organizationId, updated.id);
      return oneResource(reply, read.configuration.updatedAt).send(toPublicConfiguration(read, organizationId));
    },
  );

  // Every version, or only the drafts or the published ones, highest
  // first; small and bounded, so one page.
  typed.get(
    "/configurations/:configurationId/versions",
    {
      config: { access: "read" },
      schema: {
        params: ConfigurationParamsSchema,
        querystring: PublicListConfigurationVersionsQuerySchema,
        response: { 200: PublicConfigurationVersionsSchema, ...readErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { status } = request.query;
      const versions = await service.listVersions(actor, actor.context.organizationId, request.params.configurationId, status ?? "all");
      return reply.header("cache-control", NO_STORE).send({ items: versions.map(toPublicVersionSummary), nextCursor: null });
    },
  );

  // The next version, from the latest (its pin, suites and validation
  // pipelines), holding the text, validated first on that pin unless
  // `?validate=false` (the service's `appendVersion`).
  typed.post(
    "/configurations/:configurationId/versions",
    {
      config: { access: "write" },
      bodyLimit: CONTENT_BODY_LIMIT,
      schema: {
        params: ConfigurationParamsSchema,
        querystring: PublicCreateConfigurationVersionQuerySchema,
        body: PublicCreateConfigurationVersionRequestSchema,
        response: { 201: PublicConfigurationVersionSchema, ...appendErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { yaml, label } = request.body;
      const version = await service.appendVersion(actor, actor.context.organizationId, request.params.configurationId, {
        yamlContent: yaml,
        label: label ?? undefined,
        validate: request.query.validate,
      });
      return oneResource(reply.status(201), version.updatedAt)
        .header("location", `${configurationLocation(version.configurationId)}/versions/${version.versionNumber}`)
        .send(toPublicVersion(version));
    },
  );

  // One version by its number, with its text.
  typed.get(
    "/configurations/:configurationId/versions/:versionNumber",
    {
      config: { access: "read" },
      schema: {
        params: VersionParamsSchema,
        response: { 200: PublicConfigurationVersionSchema, ...readErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const { configurationId, versionNumber } = request.params;
      const versionId = await service.versionIdOf(actor, organizationId, configurationId, versionNumber);
      const { version } = await service.getVersion(actor, organizationId, configurationId, versionId);
      return oneResource(reply, version.updatedAt).send(toPublicVersion(version));
    },
  );

  // A draft's text and pin merged over it, the stored graph kept, under the
  // configuration's lock (the service's `patchVersion`). With
  // `?validate=true` the merged text is validated first; with `If-Match`,
  // only over the save the caller read.
  typed.patch(
    "/configurations/:configurationId/versions/:versionNumber",
    {
      config: { access: "write" },
      bodyLimit: CONTENT_BODY_LIMIT,
      schema: {
        params: VersionParamsSchema,
        querystring: PublicUpdateConfigurationVersionQuerySchema,
        body: PublicUpdateConfigurationVersionRequestSchema,
        response: { 200: PublicConfigurationVersionSchema, ...versionPatchErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const { configurationId, versionNumber } = request.params;
      const { yaml, collectorVersion } = request.body;
      const ifMatch = ifMatchOf(request);
      const versionId = await service.versionIdOf(actor, organizationId, configurationId, versionNumber);
      const saved = await service.patchVersion(actor, organizationId, configurationId, versionId, {
        yamlContent: yaml,
        collectorVersion,
        validate: request.query.validate,
        ...(ifMatch !== undefined && { ifMatch }),
      });
      return oneResource(reply, saved.updatedAt).send(toPublicVersion(saved));
    },
  );

  // The publishing service's publish, with no `expectedUpdatedAt` (the caller
  // has no tab: what is saved is published) but the caller's `If-Match`. It
  // is idempotent: a published version answers 200 as it is, its published
  // time never restamped. An empty text keeps 409
  // `configuration_version_empty`. The answer is the version.
  typed.post(
    "/configurations/:configurationId/versions/:versionNumber/publish",
    {
      config: { access: "write" },
      schema: {
        params: VersionParamsSchema,
        response: { 200: PublicConfigurationVersionSchema, ...publishErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const { configurationId, versionNumber } = request.params;
      const ifMatch = ifMatchOf(request);
      const versionId = await service.versionIdOf(actor, organizationId, configurationId, versionNumber);
      await publishing.publishVersion(actor, organizationId, configurationId, versionId, ifMatch === undefined ? {} : { ifMatch });
      // The version as published, with its text: a publish never moves its `updatedAt`, so its tag stays.
      const { version } = await service.getVersion(actor, organizationId, configurationId, versionId);
      return oneResource(reply, version.updatedAt).send(toPublicVersion(version));
    },
  );
};
