/* The account's and the catalog's reads: who the token is, its organizations, Telflo's flows. */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Session } from "../session.js";
import { defineTool, READ } from "../tool.js";
import { listOf } from "./shapes.js";

export function registerAccountTools(server: McpServer, session: Session): void {
  defineTool(
    server,
    session,
    {
      name: "whoami",
      title: "Who am I",
      description: "The Telflo server this MCP server reaches, and the token it acts with: its kind (person or service account), name, access (read or write) and organization.",
      input: z.strictObject({}),
      output: z.looseObject({ server: z.string(), kind: z.string(), tokenName: z.string(), access: z.string(), organizationId: z.string().nullable() }),
      annotations: READ,
    },
    async (_args, client) => {
      // /whoami names a service account's own organization, and none for a
      // person's token: that one is the login's (TELFLO_ORG or the stored
      // login's), as the CLI's whoami reports it.
      const who = await client.api.session.whoami();
      return { server: client.server, ...who, organizationId: who.kind === "service_account" ? who.organizationId : client.organizationId };
    },
  );

  defineTool(
    server,
    session,
    {
      name: "list_organizations",
      title: "List organizations",
      description: "The organizations the token can act in, with each one's name, type and the person's role. A service account's token acts in its own only.",
      input: z.strictObject({}),
      output: listOf("Each organization: id, name, type, role."),
      annotations: READ,
    },
    async (_args, client) => ({ items: (await client.api.organizations.list()).items }),
  );

  defineTool(
    server,
    session,
    {
      name: "list_flows",
      title: "List flows",
      description: "Telflo's flows: prebuilt collector configurations to start from, each with its signals, tags and the collector it was validated on. Without their YAML: get_flow gives it.",
      input: z.strictObject({}),
      output: listOf("Each flow: slug, name, summary, signals, tags, distribution, collectorVersion."),
      annotations: READ,
    },
    async (_args, client) => ({ items: (await client.api.flows.list()).items }),
  );

  defineTool(
    server,
    session,
    {
      name: "get_flow",
      title: "Get flow",
      description: "One flow, by its slug: its description (Markdown) and its YAML, to start a configuration from (create_configuration).",
      input: z.strictObject({ slug: z.string().min(1).describe("The flow's slug (list_flows).") }),
      output: z.looseObject({ slug: z.string(), yaml: z.string(), description: z.string() }),
      annotations: READ,
    },
    async ({ slug }, client) => await client.api.flows.get(slug),
  );

}
