import { z } from "zod";
import { CollectorDistributionIdSchema, CollectorVersionNumberSchema } from "../collector-distributions.js";
import {
  CONFIGURATION_YAML_MAXIMUM_LENGTH,
  CONFIGURATIONS_PAGE_DEFAULT_LIMIT,
  CONFIGURATIONS_PAGE_MAXIMUM_LIMIT,
  ConfigurationDescriptionSchema,
  ConfigurationNameSchema,
  ConfigurationVersionLabelSchema,
  hasUnstorableCharacter,
} from "../configurations.js";

/*
 * The public surface's request and response shapes for configurations and
 * their versions (routes 4–12): strict Zod schemas, camelCase, reusing the
 * platform's contracts where they already hold a field (the name, the
 * description, the label, the YAML's limit, the collector version's and the
 * distribution's formats).
 *
 * A version's name is its `label` (1–80). The YAML is `yaml`.
 */

/**
 * A version's number in a path: a positive integer of at most nine digits,
 * written plainly: no sign, no leading zero, no exponent (`07`, `1e2`, `0`
 * and `-1` are 400 `invalid_request`).
 */
export const PublicVersionNumberSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,8}$/, "Expected a version number: a positive integer.")
  .transform(Number);

/**
 * A version's YAML in a request: the platform's limit, and no character
 * Postgres can't store exactly. A configuration's create stores it as given;
 * a version's append validates it unless `?validate=false`, and its PATCH
 * only when `?validate=true`.
 */
const PublicConfigurationYamlSchema = z
  .string()
  .max(CONFIGURATION_YAML_MAXIMUM_LENGTH)
  .refine((text) => !hasUnstorableCharacter(text), "The YAML can't contain U+0000 or a lone surrogate.");

/**
 * A configuration (its list's items, its read, create and change): its own
 * data only. `latestVersionNumber` is its highest version's number, and
 * `latestPublishedVersionNumber` its highest published version's (the
 * platform can publish several), or null when none is. The YAML and the
 * collector are a version's (`GET …/versions/{n}`).
 */
export const PublicConfigurationSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string(),
    organizationId: z.string().uuid(),
    updatedAt: z.string().datetime(),
    latestVersionNumber: z.number().int().min(1),
    latestPublishedVersionNumber: z.number().int().min(1).nullable(),
  })
  .strict();

export type PublicConfiguration = z.infer<typeof PublicConfigurationSchema>;

/** `GET /configurations`: a page, most recently updated first; `nextCursor` null on the last. */
export const PublicConfigurationsPageSchema = z
  .object({
    items: z.array(PublicConfigurationSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();

export type PublicConfigurationsPage = z.infer<typeof PublicConfigurationsPageSchema>;

/**
 * `GET /configurations`' query: the browser list's cursor, `limit` 1–100 (50
 * when left out) and `cursor` a previous page's `nextCursor`. Strict:
 * anything else is 400 `invalid_request`.
 */
export const PublicListConfigurationsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(CONFIGURATIONS_PAGE_MAXIMUM_LIMIT)
      .default(CONFIGURATIONS_PAGE_DEFAULT_LIMIT),
    cursor: z.string().max(256).optional(),
  })
  .strict();

export type PublicListConfigurationsQuery = z.input<typeof PublicListConfigurationsQuerySchema>;

/**
 * `POST /configurations`: the configuration and its version 1 in one
 * transaction, holding `yaml` as given. `distribution` is the one it is
 * built for, fixed for its life; left out, the catalog's default. One the
 * catalog doesn't offer is 400 `collector_distribution_unknown`.
 */
export const PublicCreateConfigurationRequestSchema = z
  .object({
    name: ConfigurationNameSchema,
    yaml: PublicConfigurationYamlSchema,
    distribution: CollectorDistributionIdSchema.optional(),
  })
  .strict();

export type PublicCreateConfigurationRequest = z.input<typeof PublicCreateConfigurationRequestSchema>;

/**
 * `PATCH /configurations/{configurationId}`: the name, the description, both
 * or neither. The description's maximum is the platform's 500; `null` clears
 * it to `""`.
 */
export const PublicUpdateConfigurationRequestSchema = z
  .object({
    name: ConfigurationNameSchema.optional(),
    description: ConfigurationDescriptionSchema.nullable()
      .optional()
      .transform((description) => (description === null ? "" : description)),
  })
  .strict();

export type PublicUpdateConfigurationRequest = z.input<typeof PublicUpdateConfigurationRequestSchema>;

/** A version's status: published or not. */
export const PUBLIC_CONFIGURATION_VERSION_STATUSES = ["draft", "published"] as const;

export type PublicConfigurationVersionStatus = (typeof PUBLIC_CONFIGURATION_VERSION_STATUSES)[number];

/**
 * A version as the versions list answers it: no YAML. `label` is null for
 * an unnamed version; `publishedAt` null on a draft.
 */
export const PublicConfigurationVersionSummarySchema = z
  .object({
    id: z.string().uuid(),
    versionNumber: z.number().int().min(1),
    status: z.enum(PUBLIC_CONFIGURATION_VERSION_STATUSES),
    label: z.string().nullable(),
    distribution: z.string(),
    collectorVersion: z.string(),
    createdAt: z.string().datetime(),
    publishedAt: z.string().datetime().nullable(),
  })
  .strict();

export type PublicConfigurationVersionSummary = z.infer<typeof PublicConfigurationVersionSummarySchema>;

/** One version (its read, append and PATCH): the summary, its configuration's id and its YAML. */
export const PublicConfigurationVersionSchema = PublicConfigurationVersionSummarySchema.extend({
  configurationId: z.string().uuid(),
  yaml: z.string(),
}).strict();

export type PublicConfigurationVersion = z.infer<typeof PublicConfigurationVersionSchema>;

/** `GET /configurations/{configurationId}/versions`: every version, highest first, never paginated. */
export const PublicConfigurationVersionsSchema = z
  .object({
    items: z.array(PublicConfigurationVersionSummarySchema),
    nextCursor: z.null(),
  })
  .strict();

export type PublicConfigurationVersions = z.infer<typeof PublicConfigurationVersionsSchema>;

/**
 * `GET /configurations/{configurationId}/versions`' query: `status` keeps
 * only the drafts or only the published versions, still highest first, so
 * the first item is the latest of that status. Strict: any other value or
 * parameter is 400 `invalid_request`.
 */
export const PublicListConfigurationVersionsQuerySchema = z
  .object({
    status: z.enum(PUBLIC_CONFIGURATION_VERSION_STATUSES).optional(),
  })
  .strict();

export type PublicListConfigurationVersionsQuery = z.input<typeof PublicListConfigurationVersionsQuerySchema>;

/**
 * `POST /configurations/{configurationId}/versions`: the next version,
 * from the latest, holding `yaml`, with the latest's pin and its suites and
 * validation pipelines copied. `label` is the version's name,
 * 1–80 characters after trimming; left out or null, the version is
 * unnamed.
 */
export const PublicCreateConfigurationVersionRequestSchema = z
  .object({
    yaml: PublicConfigurationYamlSchema,
    label: ConfigurationVersionLabelSchema.nullable().optional(),
  })
  .strict();

export type PublicCreateConfigurationVersionRequest = z.input<typeof PublicCreateConfigurationVersionRequestSchema>;

/**
 * The version append's query: `validate`, `true` when left out, validates
 * `yaml` on the pin the new version takes from the latest before anything
 * is saved: an invalid text is 422 `configuration_invalid`. `false` stores
 * the text as given.
 */
export const PublicCreateConfigurationVersionQuerySchema = z
  .object({
    validate: z
      .enum(["true", "false"])
      .optional()
      .transform((validate) => validate !== "false"),
  })
  .strict();

export type PublicCreateConfigurationVersionQuery = z.input<typeof PublicCreateConfigurationVersionQuerySchema>;

/**
 * `PATCH /configurations/{configurationId}/versions/{versionNumber}`:
 * merges `yaml` and `collectorVersion` over a draft; a field left out keeps
 * the one stored, and neither changes nothing. A change of pin must name a
 * version the configuration's distribution offers, else 400
 * `collector_version_unknown`.
 */
export const PublicUpdateConfigurationVersionRequestSchema = z
  .object({
    yaml: PublicConfigurationYamlSchema.optional(),
    collectorVersion: CollectorVersionNumberSchema.optional(),
  })
  .strict();

export type PublicUpdateConfigurationVersionRequest = z.input<typeof PublicUpdateConfigurationVersionRequestSchema>;

/**
 * The version PATCH's query: `validate=true` validates the merged text
 * first, and an invalid text is 422 `configuration_invalid` with nothing
 * saved; `false` or left out stores the text as given.
 */
export const PublicUpdateConfigurationVersionQuerySchema = z
  .object({
    validate: z
      .enum(["true", "false"])
      .optional()
      .transform((validate) => validate === "true"),
  })
  .strict();

export type PublicUpdateConfigurationVersionQuery = z.input<typeof PublicUpdateConfigurationVersionQuerySchema>;
