/*
 * `telflo test`: a spec's sample and OTTL rules run in the sandbox on a text
 * (`-f`) or a stored version (`--config [--version]`): the client's
 * parseTestSpec, runTests and waitForRun.
 *
 * - The spec's rules are converted and checked first (the client's
 *   parseTestSpec): exit 2 naming the rule's index and field. The server's
 *   own refusal of a rule (400 `invalid_request` at `rules.N…`, or
 *   `validation_rule_invalid` with its `ruleIndex`) is named the same way
 *   (specRuleRefusal).
 * - `--save` replaces the API-owned rules on the spec's pipeline of the
 *   version `--version` names (required: it writes), then runs the saved
 *   rules; `--saved` runs them as they are. A run on a stored version says
 *   which on stderr, the latest when `--version` is left out. Each result
 *   carries its rule's name and place, from the run's own copy of its
 *   rules; an unnamed rule is `rule N`.
 * - `succeeded` exits 0; `failed` and `validation_failed` exit 4; a run
 *   that hasn't ended by the deadline (`--timeout`, else the run's duration
 *   and 120 s) exits 1. `--saved` with no saved rules is the API's 422
 *   `configuration_invalid` (exit 1); a full queue's 429 has no
 *   `Retry-After` and isn't retried (exit 1). A collector the catalog
 *   doesn't offer (400 `collector_version_unknown`, `…_retired`,
 *   `collector_distribution_unknown`) is exit 2, as validate's.
 *
 * A run's text, sample and rules are configuration text: sent in the body
 * only, never printed in a message. Results' names, errors and advisories are
 * printed in the human table, flattened to one line.
 */

import { readFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { InvalidArgumentError, type Command } from "commander";
import { parseTestSpec, specRuleRefusal, TelfloApiError, type RunTestsInput, type SavedRules, type TestRun } from "@telflo/client";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import { readInput } from "../input.js";
import { assertTestTargetUsage, testRunClock } from "../ops/test-runs.js";
import { COLLECTOR_REFUSED_CODES, describePin } from "../ops/validate.js";
import { emit, EXIT, ExitError, isJsonMode, printTable, terminalText, writeErr, writeNote, writeOut } from "../output.js";

type RuleResult = NonNullable<TestRun["validationResults"]>[number];

export const SAVE_AND_SAVED_MESSAGE = "Give at most one of --save and --saved.";
export const SAVED_NEEDS_VERSION_MESSAGE = "--save and --saved need a stored version (--config), not -f.";
export const SAVE_NEEDS_VERSION_NUMBER_MESSAGE = "--save writes the rules to a version: name it with --version <n>.";
/** The stored version a run tests, said before it waits. */
export const TESTING_VERSION_LINE = (configurationId: string, versionNumber: number, chosen: "given" | "latest"): string =>
  `Testing configuration ${configurationId} v${versionNumber}${chosen === "latest" ? " (the latest)" : ""}.`;
export const ONE_STDIN_MESSAGE = "Only one of --spec and -f can read stdin (-).";
export const RUN_FAILED_MESSAGE = "The test run failed.";
export const RULES_FAILED_MESSAGE = "The test run's rules didn't all pass.";
export const NO_OUTPUT_MESSAGE = "The run has no output to save.";
export const OUTPUT_NOT_SAVED_MESSAGE = (path: string): string => `Couldn't save the run's output to ${path}.`;

/** A cell's most characters in the human table (`--json` has them whole). */
const MAXIMUM_CELL_LENGTH = 300;

/** A whole number from 1 (`--version`, `--timeout`): commander's usage error otherwise. */
export function positiveInteger(what: string): (value: string) => number {
  return (value) => {
    if (!/^\d{1,9}$/.test(value) || Number(value) < 1) throw new InvalidArgumentError(`${what} must be a whole number from 1.`);
    return Number(value);
  };
}

/**
 * Server text (or a spec's) as one line for the terminal: C0 and C1 control
 * characters out (no escape sequence reaches the terminal), long text cut.
 * Every server string printed outside `--json` goes through it; `--output`
 * writes the run's output as it is.
 */
export function cell(text: string | null | undefined): string {
  if (text === null || text === undefined) return "";
  // Line breaks and tabs become spaces (one line), then terminalText removes every other control character.
  const flat = terminalText(text.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")).trim();
  return flat.length > MAXIMUM_CELL_LENGTH ? `${flat.slice(0, MAXIMUM_CELL_LENGTH)}…` : flat;
}

/** A result's detail in a few words: its kind and counts, never its snippets or samples. */
export function describeDetail(detail: RuleResult["detail"]): string {
  if (detail === null) return "";
  switch (detail.kind) {
    case "no_match":
      return `no match in ${detail.source} (${detail.searchedCharacters} characters searched)`;
    case "unexpected_match":
      return `${detail.totalMatchCount}${detail.moreMatches ? "+" : ""} unexpected matches in ${detail.source}`;
    case "record_mismatch":
      return `${detail.missCount} of ${detail.totalCount} ${detail.context} records missed (${detail.matchedCount} matched)`;
    case "distinct_mismatch":
      return `${detail.distinctCount} distinct values in ${detail.matchedCount} of ${detail.totalCount} records`;
  }
}

/** A rule's result with the name the person knows it by: its own, or `rule N` when it has none. */
export type NamedResult = RuleResult;

export function namedResults(results: TestRun["validationResults"]): NamedResult[] {
  return (results ?? []).map((result) => ({ ...result, name: result.name === "" ? `rule ${result.position}` : result.name }));
}

/** A 422 `configuration_invalid` with its errors' fixed words (`--saved` with none saved, a pipeline the text lacks): exit 1. */
export function configurationRefusalOf(error: unknown): TelfloApiError | undefined {
  if (!(error instanceof TelfloApiError) || error.status !== 422 || error.code !== "configuration_invalid") return undefined;
  const errors = (error.details as { errors?: unknown } | undefined)?.errors;
  const words = Array.isArray(errors)
    ? errors.map((item: unknown) => (item as { message?: unknown } | null)?.message).filter((message): message is string => typeof message === "string")
    : [];
  if (words.length === 0) return undefined;
  return new TelfloApiError(error.status, error.code, cell(`${error.message} ${words.join(" ")}`), error.details);
}

/**
 * A 400 naming a collector the catalog doesn't offer (`--collector-version`,
 * `--distribution`, the spec's or the pin's): a usage error, exit 2, as
 * validate's (a deliberate mapping: its code and status kept).
 */
export function collectorRefusalOf(error: unknown): ExitError | undefined {
  if (!(error instanceof TelfloApiError) || error.status !== 400 || !COLLECTOR_REFUSED_CODES.has(error.code ?? "")) return undefined;
  return new ExitError(error.message, EXIT.USAGE, error.code ?? undefined, error.status);
}

/** A call whose refusal may name a spec's rule, a text's error or an unknown collector. */
export async function namingRefusals<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw specRuleRefusal(error) ?? configurationRefusalOf(error) ?? collectorRefusalOf(error) ?? error;
  }
}

export interface TestCommandOptions {
  spec: string;
  file?: string;
  config?: string;
  version?: number;
  collectorVersion?: string;
  distribution?: string;
  save?: boolean;
  saved?: boolean;
  output?: string;
  timeout?: number;
}

/** What `--save` did, as `--json` reports it. */
export function savedSummary(saved: SavedRules) {
  return {
    id: saved.id,
    pipeline: saved.pipeline,
    created: saved.created,
    rulesReplaced: saved.rulesReplaced,
    rulesKept: saved.rulesKept,
  };
}

/** A count a reply gives: a whole number from 0 (the CLI prints only what it checked). */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** What a save did, in one line: `--save`'s, and `config rules save`'s. */
export const SAVED_LINE = (ruleCount: number, pipeline: string, versionNumber: number, saved: Pick<SavedRules, "rulesReplaced" | "rulesKept">): string =>
  `Saved ${ruleCount} rules to the ${cell(pipeline)} validation pipeline of version ${versionNumber} (${savedCounts(saved)}).`;

/** `--save`'s counts, or fixed words when the reply's aren't counts. */
export function savedCounts(saved: Pick<SavedRules, "rulesReplaced" | "rulesKept">): string {
  return isCount(saved.rulesReplaced) && isCount(saved.rulesKept)
    ? `replaced ${saved.rulesReplaced} API-owned, kept ${saved.rulesKept}`
    : "the server's counts were unreadable";
}

function renderRun(run: TestRun, results: readonly NamedResult[]): string {
  const lines = [`Run ${cell(run.id)}: ${cell(run.status)}${isCount(run.durationMs) ? ` (${run.durationMs} ms)` : ""}`];
  if (run.errorMessage !== null) lines.push(`Error: ${cell(run.errorMessage)}`);
  if (results.length > 0) {
    lines.push(
      printTable(
        results.map((result) => ({
          "#": result.position,
          rule: cell(result.name),
          result: result.passed ? "PASS" : "FAIL",
          error: cell(result.error),
          advisory: cell(result.advisory),
          detail: cell(describeDetail(result.detail)),
        })),
        ["#", "rule", "result", "error", "advisory", "detail"],
      ),
    );
  }
  return lines.join("\n");
}

/** `telflo test`. */
export async function runTestCommand(options: TestCommandOptions, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  assertTestTargetUsage({ hasYaml: options.file !== undefined, configurationId: options.config, version: options.version });
  const save = options.save === true;
  const saved = options.saved === true;
  if (save && saved) throw new ExitError(SAVE_AND_SAVED_MESSAGE, EXIT.USAGE);
  if ((save || saved) && options.file !== undefined) throw new ExitError(SAVED_NEEDS_VERSION_MESSAGE, EXIT.USAGE);
  if (save && options.version === undefined) throw new ExitError(SAVE_NEEDS_VERSION_NUMBER_MESSAGE, EXIT.USAGE);
  if (options.spec === "-" && options.file === "-") throw new ExitError(ONE_STDIN_MESSAGE, EXIT.USAGE);

  const specText = await readInput(options.spec);
  // A spec's `sample:` file is relative to the spec's folder (stdin's: the working one).
  const specFolder = options.spec === "-" ? process.cwd() : dirname(resolve(options.spec));
  const spec = await parseTestSpec(specText, { readFile: (path) => readFile(resolve(specFolder, path), "utf8"), allowMissingRules: saved });
  if (saved && spec.rules.length > 0) {
    writeNote(`Ignoring the spec's ${spec.rules.length} rules: --saved runs the version's saved rules.`);
  }

  // Every usage check before the login (a file that can't be read, a malformed --config: exit 2).
  const yaml = options.file === undefined ? undefined : await readInput(options.file);
  const configurationId = options.config === undefined ? undefined : requireId(options.config, "configuration");
  const clock = testRunClock();
  const { api, workflows } = requireClient(env, { sleep: (milliseconds) => clock.sleep(milliseconds), now: () => clock.now() });
  const collector = { collectorVersion: options.collectorVersion, distribution: options.distribution };
  const input: RunTestsInput =
    yaml === undefined
      ? { spec, collector, source: { configurationId: configurationId!, version: options.version }, rules: save ? "save" : saved ? "saved" : "inline" }
      : { spec, collector, source: configurationId === undefined ? { yaml } : { yaml, configurationId, version: options.version } };
  const started = await namingRefusals(() => workflows.runTests(input));

  if (!isJsonMode()) {
    const pinnedFrom = started.collector.pinnedFrom;
    if (pinnedFrom !== undefined) {
      const { collectorVersion, distribution } = started.collector;
      writeErr(
        `Testing on ${cell(describePin({ collectorVersion: collectorVersion ?? "", distribution: distribution ?? "" }))} ` +
          `(the pin of configuration ${pinnedFrom.configurationId} v${pinnedFrom.versionNumber}).`,
      );
    }
    if (started.source.kind === "version") {
      writeErr(TESTING_VERSION_LINE(started.source.configurationId, started.source.versionNumber, started.source.chosen));
    }
    if (started.saved !== undefined && started.source.kind === "version") {
      writeOut(SAVED_LINE(spec.rules.length, spec.pipeline, started.source.versionNumber, started.saved));
    }
    writeErr(`Test run ${cell(started.runId)} queued: waiting for it to end.`);
  }

  const timeoutMs = options.timeout === undefined ? started.waitTimeoutMs : options.timeout * 1000;
  const run = await workflows.waitForRun(started.runId, { timeoutMs });

  if (options.output !== undefined) {
    try {
      writeFileSync(options.output, await api.testRuns.output(started.runId));
    } catch (error) {
      writeNote(error instanceof TelfloApiError && error.status === 404 ? NO_OUTPUT_MESSAGE : OUTPUT_NOT_SAVED_MESSAGE(options.output));
    }
  }

  const results = namedResults(run.validationResults);
  emit(
    {
      ...run,
      rulesSource: save || saved ? "saved" : "inline",
      results,
      ...(started.saved === undefined ? {} : { savedPipeline: savedSummary(started.saved) }),
    },
    () => renderRun(run, results),
  );
  if (run.status === "failed") throw new ExitError(RUN_FAILED_MESSAGE, EXIT.FAILED, "test_run_failed");
  if (run.status === "validation_failed") throw new ExitError(RULES_FAILED_MESSAGE, EXIT.FAILED, "test_run_validation_failed");
}

export function registerTestCommand(program: Command): void {
  program
    .command("test")
    .description("Run a test (a sample and OTTL rules) on a configuration in the sandbox")
    .requiredOption("--spec <file>", "the test spec's YAML file, or - for stdin")
    .option("-f, --file <file>", "the configuration's YAML file, or - for stdin")
    .option("--config <id>", "a stored configuration to test; with -f, only its collector pin is used")
    .option("--version <n>", "the version to test (with --config; default the latest)", positiveInteger("--version"))
    .option("--collector-version <version>", "the collector version to run on (over the spec's and the pin's)")
    .option("--distribution <distribution>", "the collector distribution to run on (over the spec's and the pin's)")
    .option("--save", "save the spec's rules as the version's validation rules for its pipeline, then run them (needs --version; telflo config rules show reads them)")
    .option("--saved", "run the version's saved validation rules instead of the spec's")
    .option("--output <file>", "save the run's output to a file")
    .option("--timeout <seconds>", "how long to wait for the run (default its duration and 120 s)", positiveInteger("--timeout"))
    .action((options: TestCommandOptions) => runTestCommand(options));
}
