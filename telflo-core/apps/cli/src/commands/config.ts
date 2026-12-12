/*
 * The `config` commands: `list`, `get`, `pull`, `create`, `publish`, `push`,
 * added to the `config` command `program.ts` creates (`config rules
 * show|save` are `config-rules.ts`'). Each is one call of the client, or one of its
 * workflows (`pull`: pullVersion; `push`: pushVersion). They print the
 * public API's fields: `latestVersionNumber`, `latestPublishedVersionNumber`,
 * a version's pin (`distribution`, `collectorVersion`) and its `label`.
 *
 * A configuration's YAML is printed only where it's asked for (`pull`, byte
 * for byte: data, not a message), and the collector's errors only as
 * `push`'s output: never in an error's message. Every other server string
 * in a human line goes through `terminalText` (tables strip their cells
 * themselves).
 */

import { writeFileSync } from "node:fs";
import type { Command } from "commander";
import type { ConfigurationsApi } from "@telflo/client";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import { readInput } from "../input.js";
import { parseVersionNumber, pushRefusalOf } from "../ops/configurations.js";
import { describePin, renderValidationErrors } from "../ops/validate.js";
import { emit, EXIT, ExitError, isJsonMode, printTable, terminalText, writeErr, writeYaml } from "../output.js";

export const NO_CONFIGURATIONS_MESSAGE = "No configurations.";
export const CANNOT_WRITE_MESSAGE = (path: string): string => `Can't write the file ${path}.`;
export const PUSH_INVALID_MESSAGE = "The configuration failed validation: nothing was saved.";
export const LABEL_AND_DESCRIPTION_MESSAGE = "Give --label or --description (its alias), not both.";
export const PUSH_TARGET_MESSAGE = "Give --version <n> (the draft to update) or --new (a new version).";
export const PUSH_BOTH_TARGETS_MESSAGE = "Give --version <n> or --new, not both.";
export const LABEL_NEEDS_NEW_MESSAGE = "--label names a new version: use it with --new.";

type Configuration = Awaited<ReturnType<ConfigurationsApi["get"]>>;

function published(configuration: Pick<Configuration, "latestPublishedVersionNumber">): string | null {
  return configuration.latestPublishedVersionNumber === null ? null : `v${configuration.latestPublishedVersionNumber}`;
}

/** Writes a file the command was asked to (`-o`): a failure is fixed words naming the path given, exit 2. */
export function writeOutputFile(path: string, text: string): void {
  try {
    writeFileSync(path, text);
  } catch {
    throw new ExitError(CANNOT_WRITE_MESSAGE(path), EXIT.USAGE);
  }
}

/** `telflo config list`: every page. */
export async function configList(): Promise<void> {
  const rows = await requireClient().api.configurations.listAll();
  emit(rows, () =>
    rows.length === 0
      ? NO_CONFIGURATIONS_MESSAGE
      : printTable(
          rows.map((row) => ({
            id: row.id,
            name: row.name,
            published: published(row) ?? "-",
            latest: `v${row.latestVersionNumber}`,
          })),
          ["id", "name", "published", "latest"],
        ),
  );
}

/** `telflo config get <id>`: the configuration and its versions (two calls); the collector line is the latest version's pin. */
export async function configGet(id: string): Promise<void> {
  const configurationId = requireId(id, "configuration");
  const { api } = requireClient();
  const configuration = await api.configurations.get(configurationId);
  const versions = (await api.configurations.listVersions(configurationId)).items;
  const latest = versions.find((version) => version.versionNumber === configuration.latestVersionNumber);
  emit({ ...configuration, versions }, () =>
    [
      `${terminalText(configuration.name)} (${configuration.id})`,
      `published: ${published(configuration) ?? "no"}`,
      ...(latest === undefined ? [] : [`collector: ${terminalText(describePin(latest))} (v${latest.versionNumber}'s pin)`]),
      "",
      printTable(
        versions.map((version) => ({
          version: `v${version.versionNumber}`,
          status: version.status,
          label: version.label,
          collector: describePin(version),
          created: version.createdAt,
        })),
        ["version", "status", "label", "collector", "created"],
      ),
    ].join("\n"),
  );
}

/** `telflo config pull <id> [--version <n>] [-o <file>]`: the YAML exactly as stored, its pin on stderr. */
export async function configPull(id: string, options: { version?: number; out?: string }): Promise<void> {
  const configurationId = requireId(id, "configuration");
  const { version } = await requireClient().workflows.pullVersion({ configurationId, version: options.version });
  const pulled = { id: configurationId, versionNumber: version.versionNumber, yaml: version.yaml };
  const pin = { distribution: version.distribution, collectorVersion: version.collectorVersion };
  // The pin every time: whoever edits the file next validates and tests it on that collector (`--config <id>`).
  const pinned = `pinned to ${terminalText(describePin(pin))}`;
  if (options.out !== undefined) {
    const out = options.out;
    writeOutputFile(out, pulled.yaml);
    emit(
      { id: pulled.id, versionNumber: pulled.versionNumber, out, ...pin },
      () => `Wrote v${pulled.versionNumber} to ${out} (${pinned}). Validate or test it on that collector with --config ${pulled.id}.`,
    );
  } else if (isJsonMode()) {
    emit({ id: pulled.id, versionNumber: pulled.versionNumber, yaml: pulled.yaml, ...pin }, () => "");
  } else {
    writeYaml(pulled.yaml);
    writeErr(`# v${pulled.versionNumber}, ${pinned}`);
  }
}

/** `telflo config create --name <name> -f <file>`: the configuration and its draft v1. */
export async function configCreate(options: { name: string; file: string }): Promise<void> {
  const yaml = await readInput(options.file);
  const created = await requireClient().api.configurations.create({ name: options.name, yaml });
  emit(
    created,
    () =>
      `Created configuration "${terminalText(created.name)}" (${created.id}) with draft v${created.latestVersionNumber}. ` +
      `Publish it with: telflo config publish ${created.id} --version ${created.latestVersionNumber}`,
  );
}

/** `telflo config publish <id> --version <n>`: answers the version, so the line names the configuration by its id. */
export async function configPublish(id: string, options: { version: number }): Promise<void> {
  const configurationId = requireId(id, "configuration");
  const version = await requireClient().api.configurations.publishVersion(configurationId, options.version);
  emit(version, () => `Published v${version.versionNumber} of configuration ${configurationId}.`);
}

/** `--label`, or `--description` (its alias): both is a usage error. Its length is the API's to check. */
export function labelOf(options: { label?: string; description?: string }): string | undefined {
  if (options.label !== undefined && options.description !== undefined) throw new ExitError(LABEL_AND_DESCRIPTION_MESSAGE, EXIT.USAGE);
  return options.label ?? options.description;
}

export interface PushOptions {
  file: string;
  version?: number;
  new?: boolean;
  publish?: boolean;
  label?: string;
  description?: string;
}

/** What `push` saves to: `--version <n>`, a draft PATCHed in place, or `--new`, the next version. One of them, never a default. */
export function pushTargetOf(options: Pick<PushOptions, "version" | "new">): { version: number } | "new" {
  if (options.version !== undefined && options.new === true) throw new ExitError(PUSH_BOTH_TARGETS_MESSAGE, EXIT.USAGE);
  if (options.version !== undefined) return { version: options.version };
  if (options.new === true) return "new";
  throw new ExitError(PUSH_TARGET_MESSAGE, EXIT.USAGE);
}

/**
 * `telflo config push <id> -f <file> (--version <n> | --new) [--publish]
 * [--label <text>]`: pushVersion. Invalid YAML prints the collector's
 * errors (stdout, or the JSON) and exits 4; nothing is saved.
 */
export async function configPush(id: string, options: PushOptions): Promise<void> {
  // Every usage check before the login: the target, the label, the id, the file.
  const target = pushTargetOf(options);
  const label = labelOf(options);
  if (label !== undefined && target !== "new") throw new ExitError(LABEL_NEEDS_NEW_MESSAGE, EXIT.USAGE);
  const configurationId = requireId(id, "configuration");
  const yaml = await readInput(options.file);
  const result = await requireClient()
    .workflows.pushVersion({ configurationId, yaml, target, label, publish: options.publish === true })
    .catch((error: unknown) => {
      throw pushRefusalOf(error, target);
    });
  if (result.status === "invalid") {
    emit({ status: result.status, errors: result.errors }, () => ["Invalid:", ...renderValidationErrors(result.errors)].join("\n"));
    throw new ExitError(PUSH_INVALID_MESSAGE, EXIT.FAILED);
  }
  const { action, versionNumber } = result;
  emit(
    { action, versionNumber, published: result.published },
    () =>
      `${action === "patched" ? "Updated draft" : "Created"} v${versionNumber}` +
      (result.published ? " and published it." : `. Publish it with: telflo config publish ${configurationId} --version ${versionNumber}`),
  );
}

export function registerConfigCommands(config: Command): void {
  config
    .command("list")
    .description("List the configurations")
    .action(() => configList());

  config
    .command("get")
    .description("Show a configuration and its versions")
    .argument("<id>", "the configuration's id")
    .action((id: string) => configGet(id));

  config
    .command("pull")
    .description("Print or save a configuration's YAML (the latest version, or --version)")
    .argument("<id>", "the configuration's id")
    .option("--version <n>", "a version's number", parseVersionNumber)
    .option("-o, --out <file>", "write the YAML to a file instead of stdout")
    .action((id: string, options: { version?: number; out?: string }) => configPull(id, options));

  config
    .command("create")
    .description("Create a configuration (and its draft v1) from a YAML file")
    .requiredOption("--name <name>", "the configuration's name")
    .requiredOption("-f, --file <file>", "the YAML file, or - for stdin")
    .action((options: { name: string; file: string }) => configCreate(options));

  config
    .command("publish")
    .description("Publish a version")
    .argument("<id>", "the configuration's id")
    .requiredOption("--version <n>", "the version's number", parseVersionNumber)
    .action((id: string, options: { version: number }) => configPublish(id, options));

  config
    .command("push")
    .description("Push a YAML file, validated: as a draft's new text (--version <n>), or as a new version (--new)")
    .argument("<id>", "the configuration's id")
    .requiredOption("-f, --file <file>", "the YAML file, or - for stdin")
    .option("--version <n>", "the draft version to update in place", parseVersionNumber)
    .option("--new", "add the text as the configuration's next version")
    .option("--publish", "publish the version pushed")
    .option("--label <text>", "the new version's label (with --new)")
    .option("--description <text>", "the same as --label")
    .action((id: string, options: PushOptions) => configPush(id, options));
}
