/*
 * The configurations: read them and their versions, create one, push a text
 * as a draft's new text or as the next version (validated first), publish
 * a version, and read a version's saved validation rules.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { TelfloApiError } from "@telflo/client";
import { z } from "zod";
import type { Session } from "../session.js";
import { defineTool, READ, WRITE, WRITE_IDEMPOTENT } from "../tool.js";
import { apiObject, choice, configurationId, listOf, versionNumber, yamlText } from "./shapes.js";

export const PUSH_CHANGED_MESSAGE = "The configuration's latest version changed while it was being pushed: nothing was saved. Push it again.";
export const PUSH_PUBLISHED_MESSAGE = (versionNumber: number): string =>
  `Version ${versionNumber} is published and can't change: nothing was saved. Push it with target "new" to save it as the next version.`;
export const PUSH_UNAVAILABLE_MESSAGE = (message: string): string => `Couldn't validate the configuration, so nothing was saved: ${message}`;

/**
 * A push's refusal in the tool's words, its code and status kept: a
 * published version (which a retry can't change), another save first, or
 * nothing checked.
 */
function pushRefusalOf(error: unknown, target: number | "new"): unknown {
  if (!(error instanceof TelfloApiError)) return error;
  if (error.status === 409 && error.code === "configuration_version_published" && target !== "new") {
    return new TelfloApiError(409, error.code, PUSH_PUBLISHED_MESSAGE(target));
  }
  if (error.status === 409 && error.code === "configuration_version_changed") return new TelfloApiError(409, error.code, PUSH_CHANGED_MESSAGE);
  if (error.status === 503) return new TelfloApiError(503, error.code, PUSH_UNAVAILABLE_MESSAGE(error.message));
  return error;
}

const validationErrors = z.array(z.strictObject({ message: z.string(), componentPath: z.string().nullable() }));

export function registerConfigurationTools(server: McpServer, session: Session): void {
  defineTool(
    server,
    session,
    {
      name: "list_configurations",
      title: "List configurations",
      description: "Every configuration the token can see, most recently updated first: id, name, description, latestVersionNumber and latestPublishedVersionNumber (null when none is published).",
      input: z.strictObject({}),
      output: listOf("Each configuration."),
      annotations: READ,
    },
    async (_args, client) => ({ items: await client.api.configurations.listAll() }),
  );

  defineTool(
    server,
    session,
    {
      name: "get_configuration",
      title: "Get configuration",
      description: "A configuration and its versions, highest first: each version's number, status (draft or published), label and collector pin (distribution, collectorVersion). Without YAML: get_configuration_version gives it.",
      input: z.strictObject({ configuration_id: configurationId }),
      output: z.strictObject({ configuration: apiObject, versions: z.array(apiObject) }),
      annotations: READ,
    },
    async ({ configuration_id }, client) => ({
      configuration: await client.api.configurations.get(configuration_id),
      versions: (await client.api.configurations.listVersions(configuration_id)).items,
    }),
  );

  defineTool(
    server,
    session,
    {
      name: "get_configuration_version",
      title: "Get configuration version",
      description: "One version's YAML and the collector it is pinned to (distribution, collectorVersion): the version given, else the latest. `chosen` says which.",
      input: z.strictObject({ configuration_id: configurationId, version: versionNumber.optional().describe("The version's number; left out, the latest.") }),
      output: z.strictObject({ version: apiObject, versionNumber, chosen: choice }),
      annotations: READ,
    },
    async ({ configuration_id, version }, client) => await client.workflows.pullVersion({ configurationId: configuration_id, version }),
  );

  defineTool(
    server,
    session,
    {
      name: "get_validation_rules",
      title: "Get validation rules",
      description: "The validation pipelines saved on a version (the version given, else the latest), each with its rules: what run_test with rules \"saved\" runs and the Validation tab shows.",
      input: z.strictObject({ configuration_id: configurationId, version: versionNumber.optional().describe("The version's number; left out, the latest.") }),
      output: z.strictObject({ versionNumber, chosen: choice, items: z.array(apiObject) }),
      annotations: READ,
    },
    async ({ configuration_id, version }, client) => await client.workflows.rulesOf({ configurationId: configuration_id, version }),
  );

  defineTool(
    server,
    session,
    {
      name: "create_configuration",
      title: "Create configuration",
      description: "A new configuration from a YAML, as its draft version 1. Publish it with publish_configuration_version.",
      input: z.strictObject({ name: z.string().describe("The configuration's name."), yaml: yamlText }),
      output: apiObject,
      annotations: WRITE,
    },
    async ({ name, yaml }, client) => await client.api.configurations.create({ name, yaml }),
  );

  defineTool(
    server,
    session,
    {
      name: "push_configuration_version",
      title: "Push configuration version",
      description:
        "Save a YAML to a configuration, validated first on the collector the version is pinned to: as a draft version's new text (target: its number; a published version never changes), or as the next version (target: \"new\", with an optional label). With publish, the saved version is published too. An invalid YAML is a result, status \"invalid\", with the collector's errors: nothing is saved. Read versionNumber from the result; never assume it.",
      input: z.strictObject({
        configuration_id: configurationId,
        yaml: yamlText,
        target: z.union([z.literal("new"), versionNumber]).describe("A draft version's number, to replace its text, or \"new\", for the next version."),
        label: z.string().optional().describe("The new version's name: with target \"new\" only."),
        publish: z.boolean().optional().describe("Publish the saved version too."),
      }),
      output: z.strictObject({
        status: z.enum(["saved", "invalid"]),
        action: z.enum(["patched", "appended"]).optional(),
        versionNumber: versionNumber.optional(),
        published: z.boolean().optional(),
        errors: validationErrors.optional(),
      }),
      annotations: WRITE,
    },
    async ({ configuration_id, yaml, target, label, publish }, client) => {
      try {
        return await client.workflows.pushVersion({
          configurationId: configuration_id,
          yaml,
          target: target === "new" ? "new" : { version: target },
          label,
          publish: publish === true,
        });
      } catch (error) {
        throw pushRefusalOf(error, target);
      }
    },
  );

  defineTool(
    server,
    session,
    {
      name: "publish_configuration_version",
      title: "Publish configuration version",
      description: "Publish a version: it can then be assigned to a fleet's groups (assign_version). Published versions never change. Publishing one already published changes nothing.",
      input: z.strictObject({ configuration_id: configurationId, version: versionNumber.describe("The version's number.") }),
      output: apiObject,
      annotations: WRITE_IDEMPOTENT,
    },
    async ({ configuration_id, version }, client) => await client.api.configurations.publishVersion(configuration_id, version),
  );
}
