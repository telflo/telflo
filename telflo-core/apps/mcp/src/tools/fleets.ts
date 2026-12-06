/*
 * The fleets: list and create them, list a fleet's groups, create a group
 * serving a configuration's version, and assign a version to a group.
 * There is no install command: it holds the fleet's bearer, and a tool's
 * result lands in the model's context and the host's transcript (the
 * server's instructions point to `telflo fleet install`).
 */

import type { McpServer } from "@modelcontextprotocol/server";
import type { BodyOf, KubernetesRole } from "@telflo/client";
import { z } from "zod";
import { everyOf } from "../choices.js";
import type { Session } from "../session.js";
import { defineTool, READ, WRITE, WRITE_IDEMPOTENT } from "../tool.js";
import { apiObject, choice, configurationId, fleetId, listOf, versionNumber } from "./shapes.js";

type CreateFleetRequest = BodyOf<"createFleet">;

/** A fleet's types and its connection token's lifetimes: the API's, held to the OpenAPI document at compile time. */
const FLEET_TYPES = everyOf<CreateFleetRequest["type"]>()(["server", "kubernetes-supervisor"]);
const FLEET_TOKEN_EXPIRIES = everyOf<NonNullable<CreateFleetRequest["expiresIn"]>>()(["180d", "1y", "2y", "never"]);
/** A new group's roles: every role but the Default group's node. */
const NEW_GROUP_ROLES = everyOf<Exclude<KubernetesRole, "node">>()(["cluster", "gateway"]);

const groupSettings = {
  replicas: z.number().int().min(1).optional().describe("A gateway group's replicas (kubernetes-supervisor fleets)."),
  namespace: z.string().optional().describe("A Kubernetes group's namespace."),
};

export function registerFleetTools(server: McpServer, session: Session): void {
  defineTool(
    server,
    session,
    {
      name: "list_fleets",
      title: "List fleets",
      description: "Every fleet of the organization, newest first: id, label, type (server or kubernetes-supervisor), status.",
      input: z.strictObject({}),
      output: listOf("Each fleet."),
      annotations: READ,
    },
    async (_args, client) => ({ items: await client.api.fleets.listAll() }),
  );

  defineTool(
    server,
    session,
    {
      name: "create_fleet",
      title: "Create fleet",
      description:
        "A new fleet. Its Default group serves nothing yet: assign a published version to it (assign_version), then the person installs a collector with `telflo fleet install`. The reply holds no credential.",
      input: z.strictObject({
        label: z.string().describe("The fleet's label, unique in the organization."),
        type: z.enum(FLEET_TYPES).describe("server for Docker or Linux hosts, kubernetes-supervisor for a cluster."),
        expires_in: z.enum(FLEET_TOKEN_EXPIRIES).optional().describe("The connection token's lifetime; left out, never."),
      }),
      output: apiObject,
      annotations: WRITE,
    },
    async ({ label, type, expires_in }, client) => await client.api.fleets.create({ label, type, ...(expires_in === undefined ? {} : { expiresIn: expires_in }) }),
  );

  defineTool(
    server,
    session,
    {
      name: "list_groups",
      title: "List groups",
      description: "A fleet's collector groups, the Default group first: each one's name, role, the configuration and version it serves, replicas and namespace.",
      input: z.strictObject({ fleet_id: fleetId }),
      output: listOf("Each group."),
      annotations: READ,
    },
    async ({ fleet_id }, client) => ({ items: (await client.api.fleets.listGroups(fleet_id)).items }),
  );

  defineTool(
    server,
    session,
    {
      name: "create_group",
      title: "Create group",
      description:
        "A new collector group serving a configuration's version: the one given, else the highest published (`chosen` says which; nothing published is an error). On a kubernetes-supervisor fleet a group named cluster is the Cluster, any other a gateway pool.",
      input: z.strictObject({
        fleet_id: fleetId,
        configuration_id: configurationId,
        name: z.string().describe("The new group's name."),
        version: versionNumber.optional().describe("The version's number; left out, the highest published."),
        role: z.enum(NEW_GROUP_ROLES).optional().describe("A Kubernetes group's role; it must match its name, and is fixed once made."),
        ...groupSettings,
      }),
      output: z.strictObject({ group: apiObject, versionNumber, chosen: choice }),
      annotations: WRITE,
    },
    async ({ fleet_id, configuration_id, name, version, role, replicas, namespace }, client) =>
      await client.workflows.createGroup({ fleetId: fleet_id, configurationId: configuration_id, name, version, role, replicas, namespace }),
  );

  defineTool(
    server,
    session,
    {
      name: "assign_version",
      title: "Assign version",
      description:
        "Send a configuration's version to a group: the version given, else the highest published; the group given, else the one serving the configuration, else the fleet's Default group when it serves nothing. `chosen` and `groupChosen` say which. Several groups serving it, or none and a busy Default group, is an error naming the way on.",
      input: z.strictObject({
        fleet_id: fleetId,
        configuration_id: configurationId,
        group_id: z.uuid().optional().describe("The group's id (list_groups)."),
        version: versionNumber.optional().describe("The version's number; left out, the highest published."),
        ...groupSettings,
      }),
      output: z.strictObject({ group: apiObject, versionNumber, chosen: choice, groupChosen: z.enum(["given", "serving", "default"]) }),
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ fleet_id, configuration_id, group_id, version, replicas, namespace }, client) =>
      await client.workflows.assignVersion({ fleetId: fleet_id, groupId: group_id, configurationId: configuration_id, version, replicas, namespace }),
  );
}
