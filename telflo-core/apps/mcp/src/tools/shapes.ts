/*
 * The tools' shared input fields and output shapes. An output is the API's
 * own reply, so its schema names the top-level fields and lets each object
 * carry the rest as the API answers it (a field the API adds never breaks a
 * tool). Inputs are snake_case, as MCP tools' usually are.
 */

import { z } from "zod";

/** An object as the API answers it. */
export const apiObject = z.looseObject({});

/** A list as the API answers it, every page. */
export const listOf = (description: string) => z.strictObject({ items: z.array(apiObject).describe(description) });

export const configurationId = z.uuid().describe("The configuration's id (list_configurations).");
export const fleetId = z.uuid().describe("The fleet's id (list_fleets).");
export const versionNumber = z.number().int().min(1);
export const yamlText = z.string().describe("A collector configuration's YAML, exactly as it should be stored or checked.");

/** Which version a workflow used: the one given, the latest, or the highest published. */
export const choice = z.enum(["given", "latest", "latestPublished"]);
