import { TelfloApiError, TelfloArgumentError } from "../api/errors.js";
import type { ReplyOf, TelfloApi } from "../api/telflo-api.js";
import { SavedNotPublished } from "./errors.js";

/*
 * The configurations' workflows: pulling a version, pushing a text as a
 * version, and reading a version's validation rules. Each names the version
 * it chose in its result (`chosen`), takes its numbers as given (the tool
 * parses its flags; the API refuses the rest, a number it hasn't being its
 * 404 as a TelfloApiError), and holds no text but in its result: the YAML
 * and the collector's errors never reach an error's message.
 *
 * Every write is the last write wins: no `If-Match` (rows 3.18, 3.35).
 */

/** A configuration version, with its YAML (`GET …/versions/{n}`). */
export type ConfigurationVersion = ReplyOf<"getConfigurationVersion">;

/** A version's validation pipelines, each with its rules (`GET …/versions/{n}/validation-pipelines`). */
export type ValidationPipeline = ReplyOf<"listValidationPipelines">["items"][number];

/** Which version a workflow used: the one given, or the configuration's latest. */
export type VersionChoice = "given" | "latest";

/** One of the collector's errors, as a 422 `configuration_invalid`'s `details.errors` carries it. */
export interface ValidationErrorItem {
  message: string;
  componentPath: string | null;
}

export interface PullVersionInput {
  configurationId: string;
  /** Left out, the latest. */
  version?: number | undefined;
}

export interface PulledVersion {
  version: ConfigurationVersion;
  versionNumber: number;
  chosen: VersionChoice;
}

export interface PushVersionInput {
  configurationId: string;
  yaml: string;
  /** An existing draft's number, PATCHed with `?validate=true`, or `"new"`, the next version, validated. */
  target: { version: number } | "new";
  /** The new version's name: with `"new"` only. */
  label?: string | undefined;
  /** Publish the saved version after. */
  publish?: boolean | undefined;
}

export type PushVersionResult =
  | { status: "saved"; action: "patched" | "appended"; versionNumber: number; published: boolean }
  | { status: "invalid"; errors: ValidationErrorItem[] };

export interface RulesOfInput {
  configurationId: string;
  /** Left out, the latest. */
  version?: number | undefined;
}

export interface VersionRules {
  versionNumber: number;
  chosen: VersionChoice;
  items: ValidationPipeline[];
}

/** A label with a number: a new version's name, so refused before any call. */
export const LABEL_WITH_VERSION_MESSAGE = "A label names a new version: push with target \"new\" to use one.";

/** The version a workflow reads: the one given, else the configuration's latest (`GET /configurations/{id}`). */
export async function chooseVersion(
  api: Pick<TelfloApi, "configurations">,
  configurationId: string,
  version: number | undefined,
): Promise<{ versionNumber: number; chosen: VersionChoice }> {
  if (version !== undefined) return { versionNumber: version, chosen: "given" };
  const configuration = await api.configurations.get(configurationId);
  return { versionNumber: configuration.latestVersionNumber, chosen: "latest" };
}

/** A 422 `configuration_invalid`'s `details.errors`, read defensively: anything not an error of the collector's is left out. */
function validationErrorsOf(details: unknown): ValidationErrorItem[] {
  const errors = (details as { errors?: unknown } | null | undefined)?.errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((error: unknown) => {
    const { message, componentPath } = (error ?? {}) as { message?: unknown; componentPath?: unknown };
    if (typeof message !== "string") return [];
    return [{ message, componentPath: typeof componentPath === "string" ? componentPath : null }];
  });
}

/**
 * A version with its YAML: the one given (one call), or the latest (the
 * configuration's `latestVersionNumber`, then that version).
 */
export async function pullVersion(api: Pick<TelfloApi, "configurations">, input: PullVersionInput): Promise<PulledVersion> {
  const { versionNumber, chosen } = await chooseVersion(api, input.configurationId, input.version);
  const version = await api.configurations.getVersion(input.configurationId, versionNumber);
  return { version, versionNumber: version.versionNumber, chosen };
}

/**
 * A text saved as a version: `{ version: n }` PATCHes that draft with
 * `?validate=true`, `"new"` appends the next version (the API validates it
 * on the latest's pin). An invalid text is a result, nothing saved; any
 * other refusal (a 409 when another save got there first, a 503 when
 * nothing could check it) is the API's TelfloApiError. With `publish`, the
 * saved version is then published by the number its reply gave; a failure
 * there is SavedNotPublished, the save standing.
 */
export async function pushVersion(
  api: Pick<TelfloApi, "configurations">,
  input: PushVersionInput,
): Promise<PushVersionResult> {
  const { configurationId, yaml, target, label } = input;
  if (target !== "new" && label !== undefined) throw new TelfloArgumentError(LABEL_WITH_VERSION_MESSAGE);
  let saved: ConfigurationVersion;
  try {
    saved =
      target === "new"
        ? await api.configurations.createVersion(configurationId, { yaml, ...(label !== undefined && { label }) })
        : await api.configurations.updateVersion(configurationId, target.version, { yaml }, { validate: true });
  } catch (error) {
    if (error instanceof TelfloApiError && error.status === 422 && error.code === "configuration_invalid") {
      return { status: "invalid", errors: validationErrorsOf(error.details) };
    }
    throw error;
  }
  const action = target === "new" ? "appended" : "patched";
  if (input.publish === true) {
    try {
      await api.configurations.publishVersion(configurationId, saved.versionNumber);
    } catch (error) {
      throw new SavedNotPublished(saved.versionNumber, error);
    }
  }
  return { status: "saved", action, versionNumber: saved.versionNumber, published: input.publish === true };
}

/** A version's validation pipelines and their rules: the version given, or the latest. */
export async function rulesOf(api: Pick<TelfloApi, "configurations" | "validationPipelines">, input: RulesOfInput): Promise<VersionRules> {
  const { versionNumber, chosen } = await chooseVersion(api, input.configurationId, input.version);
  const { items } = await api.validationPipelines.list(input.configurationId, versionNumber);
  return { versionNumber, chosen, items };
}
