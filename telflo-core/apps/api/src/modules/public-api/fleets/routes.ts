import {
  ErrorResponseSchema,
  PUBLIC_FLEET_TOKEN_EXPIRY_DAYS,
  PublicCollectorGroupSchema,
  PublicCollectorGroupsSchema,
  PublicCreateCollectorGroupRequestSchema,
  PublicCreateFleetRequestSchema,
  PublicFleetCreatedSchema,
  PublicFleetSchema,
  PublicFleetsPageSchema,
  PublicInstallReplySchema,
  PublicInstallRequestSchema,
  PublicListFleetsQuerySchema,
  PublicUpdateCollectorGroupRequestSchema,
  type Fleet,
  type PublicFleet,
} from "@telflo/contracts";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { apiActorOf } from "../actor.js";
import type { PublicApiArea } from "../area.js";
import { PUBLIC_API_PREFIX } from "../route-guard.js";
import { toPublicGroup } from "./groups.js";

/*
 * The public surface's fleets, their collector groups and install commands,
 * registered into the `/api/public/v1` plugin (routes.ts), so each runs the
 * token check, the per-token limit and its access check first. Each goes
 * through the fleets service, the one instance the browser's routes share,
 * as the token's user in its organization (`apiActorOf`), with its limits:
 * a fleet's create and an install command spend the person's bearer budget. Ids are
 * plain strings, put through `canonicalIdOf` by the service, so a malformed
 * one is the resource's 404. Its OpenAPI fragment is `openapi/fleets.yaml`.
 *
 * Fleet types are the platform's (`server`, `kubernetes-supervisor`);
 * a fleet's collectors are in collector groups (`/groups`), and a group's
 * assignment is named by its configuration and version number
 * (`versionIdOf`, which only a configuration the token's user can see
 * answers).
 *
 * Secrets: a fleet's create answers no bearer. An install command's reply is a bearer
 * reply: its `command` holds the bearer, a quick-deploy link's secret or a
 * Helm values link's, so it is `no-store`, never logged (the request log
 * keeps no public query and no body), never audited (the reveal's row holds
 * ids, `via` and `platform`) and never in an error. A fleet's label and a
 * group's name reach replies only.
 *
 * A create's 201 carries its `Location`: the fleet's (`GET /fleets/{fleetId}`)
 * and the group's. An install command has none: it is never read back.
 */

const NO_STORE = "no-store";
const DAY_MS = 86_400_000;

const fleetLocation = (fleetId: string) => `${PUBLIC_API_PREFIX}/fleets/${fleetId}`;
const groupLocation = (fleetId: string, groupId: string) => `${fleetLocation(fleetId)}/groups/${groupId}`;

/** A fleet as the public surface answers it: the list's item, and the get's reply. */
function toPublicFleet({ id, label, type, status, createdAt }: Pick<Fleet, "id" | "label" | "type" | "status" | "createdAt">): PublicFleet {
  return { id, label, type, status, createdAt };
}

/** Any string for each id: the service answers one that isn't a canonical UUID with its 404. */
const FleetParamsSchema = z.object({ fleetId: z.string() });
const GroupParamsSchema = z.object({ fleetId: z.string(), groupId: z.string() });

/** Every route's refusals: the token's 401, a personal token's organization (400, 403), the 404s, the limits and the opamp-server's 503. */
const readErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  429: ErrorResponseSchema,
  503: ErrorResponseSchema,
};

/** A write's: a read token's 403 among them, a body over the limit, a conflict (409) and a refusal of the request's (422). */
const writeErrorResponses = { ...readErrorResponses, 409: ErrorResponseSchema, 413: ErrorResponseSchema, 422: ErrorResponseSchema };

export const registerFleetPublicRoutes: PublicApiArea = (api, { deps }) => {
  const { service, groupRequests } = deps.services.fleets;
  const typed = api.withTypeProvider<ZodTypeProvider>();

  // A page of the organization's fleets, newest first.
  typed.get(
    "/fleets",
    {
      config: { access: "read" },
      schema: { querystring: PublicListFleetsQuerySchema, response: { 200: PublicFleetsPageSchema, ...readErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { limit, cursor } = request.query;
      const page = await service.list(actor, actor.context.organizationId, { limit, ...(cursor === undefined ? {} : { cursor }) });
      return reply.send({
        items: page.fleets.map(toPublicFleet),
        nextCursor: page.nextCursor,
      });
    },
  );

  // The fleet, its Default group and its two tokens (the service's create,
  // spending the bearer budget as the browser's does), answered with the
  // rotate token's id and expiry and NO bearer.
  typed.post(
    "/fleets",
    {
      config: { access: "write" },
      schema: { body: PublicCreateFleetRequestSchema, response: { 201: PublicFleetCreatedSchema, ...writeErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { label, type, expiresIn } = request.body;
      const days = PUBLIC_FLEET_TOKEN_EXPIRY_DAYS[expiresIn ?? "never"];
      const rotateExpiresAt = days === null ? null : new Date(deps.now().getTime() + days * DAY_MS).toISOString();
      const outcome = await service.create(actor, actor.context.organizationId, { label, type, rotateExpiresAt });
      // No id is sent, so the platform makes one: a retry's "unchanged" can't answer.
      if (outcome.kind !== "created") throw new Error("a fleet's create without an id answered as a retry");
      const { fleet, tokens } = outcome.reply;
      return reply.status(201).header("cache-control", NO_STORE).header("location", fleetLocation(fleet.id)).send({
        id: fleet.id,
        label: fleet.label,
        type: fleet.type,
        tokenId: tokens.rotate.id,
        tokenExpiresAt: tokens.rotate.expiresAt,
      });
    },
  );

  // One fleet, as the list answers it: the fleets service's get, as the
  // browser's GET (its collectors' summary isn't the public surface's).
  typed.get(
    "/fleets/:fleetId",
    {
      config: { access: "read" },
      schema: { params: FleetParamsSchema, response: { 200: PublicFleetSchema, ...readErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      return reply.send(toPublicFleet(await service.get(actor, actor.context.organizationId, request.params.fleetId)));
    },
  );

  // A ready install command, made each time: the service builds it with the
  // shared builders, Linux's fields left out being the dialog's defaults (the
  // contract fills them). No Location: the command is a secret, never read back.
  typed.post(
    "/fleets/:fleetId/install-commands",
    {
      config: { access: "write" },
      schema: {
        params: FleetParamsSchema,
        body: PublicInstallRequestSchema,
        response: { 201: PublicInstallReplySchema, ...writeErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const answer = await service.installCommand(actor, actor.context.organizationId, request.params.fleetId, request.body);
      return reply.status(201).header("cache-control", NO_STORE).send(answer);
    },
  );

  // Every group of the fleet, the Default group first, in one page.
  typed.get(
    "/fleets/:fleetId/groups",
    {
      config: { access: "read" },
      schema: { params: FleetParamsSchema, response: { 200: PublicCollectorGroupsSchema, ...readErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      // The fleet's type gives each group's role (it never changes).
      const fleet = await service.get(actor, organizationId, request.params.fleetId);
      const groups = await service.listGroups(actor, organizationId, fleet.id);
      return reply.send({ items: groups.map((group) => toPublicGroup(group, fleet.type)), nextCursor: null });
    },
  );

  // A group assigned a published version of a configuration the token's user
  // can see, by number (fleets/group-request-service.ts).
  typed.post(
    "/fleets/:fleetId/groups",
    {
      config: { access: "write" },
      schema: {
        params: FleetParamsSchema,
        body: PublicCreateCollectorGroupRequestSchema,
        response: { 201: PublicCollectorGroupSchema, ...writeErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { group, fleetType } = await groupRequests.create(actor, actor.context.organizationId, request.params.fleetId, request.body);
      return reply.status(201).header("location", groupLocation(group.fleetId, group.id)).send(toPublicGroup(group, fleetType));
    },
  );

  // One group.
  typed.get(
    "/fleets/:fleetId/groups/:groupId",
    {
      config: { access: "read" },
      schema: { params: GroupParamsSchema, response: { 200: PublicCollectorGroupSchema, ...readErrorResponses } },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { organizationId } = actor.context;
      const fleet = await service.get(actor, organizationId, request.params.fleetId);
      const group = await service.getGroup(actor, organizationId, fleet.id, request.params.groupId);
      return reply.send(toPublicGroup(group, fleet.type));
    },
  );

  // A merge of the name, the assignment by number and a Kubernetes group's
  // settings (fleets/group-request-service.ts).
  typed.patch(
    "/fleets/:fleetId/groups/:groupId",
    {
      config: { access: "write" },
      schema: {
        params: GroupParamsSchema,
        body: PublicUpdateCollectorGroupRequestSchema,
        response: { 200: PublicCollectorGroupSchema, ...writeErrorResponses },
      },
    },
    async (request, reply) => {
      const actor = apiActorOf(request);
      const { fleetId, groupId } = request.params;
      const { group, fleetType } = await groupRequests.update(actor, actor.context.organizationId, fleetId, groupId, request.body);
      return reply.send(toPublicGroup(group, fleetType));
    },
  );
};
