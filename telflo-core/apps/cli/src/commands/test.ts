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
import { statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { InvalidArgumentError, type Command } from "commander";
import { parse } from "yaml";
import { parseTestSpec, specRuleRefusal, TelfloApiError, type RunTestsInput, type SavedRules, type TestRun } from "@telflo/client";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import { readInput } from "../input.js";
import { assertTestTargetUsage, testRunClock } from "../ops/test-runs.js";
import { COLLECTOR_REFUSED_CODES, describePin } from "../ops/validate.js";
import { emit, EXIT, ExitError, isJsonMode, printTable, terminalText, writeErr, writeNote, writeOut } from "../output.js";
import { checkTestFiles, exitCodeOf, type TestFileInput } from "../test-files/check.js";
import { indexTestFiles } from "../test-files/discover.js";
import { changesSince, gitRoot, listFiles, NOT_A_REPOSITORY_MESSAGE } from "../test-files/git.js";
import { NO_TEST_CONFIGURATION_LINE, REMOVED_LINE, renderReport, reportDocument, type RunContext } from "../test-files/render.js";
import { selectTestFiles } from "../test-files/select.js";

type RuleResult = NonNullable<TestRun["validationResults"]>[number];

export const SAVE_AND_SAVED_MESSAGE = "Give at most one of --save and --saved.";
export const CHOOSE_WHAT_TO_TEST_MESSAGE = "Choose what to test: test files, --changed-since <ref>, or --all.";
export const ONE_SELECTION_MESSAGE = "Give only one of: test files, --changed-since <ref>, --all.";
export const SINGLE_FILE_FLAGS_MESSAGE = "-f, --config, --version, --save and --saved test one test file: name exactly one.";
export const MULTI_TEST_TARGET_MESSAGE = "-f and --config run a single-test file; a file with tests: runs on its config: line.";
export const OUTPUT_FOLDER_MESSAGE = "--output names a folder when test files run (one output file a test), not a file.";
export const TESTING_ALL_LINE = "Testing all: TELFLO_TEST_ALL is set, so --changed-since is ignored.";
export const NOTHING_TO_TEST_LINE = "No test files to run.";
export const TEST_FILES_FAILED_MESSAGE = "A check failed: see the report.";
export const TEST_FILES_NOT_CHECKED_MESSAGE = "Some checks couldn't be made: see the report.";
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
  /** Test files named as arguments. */
  files?: string[];
  spec?: string;
  specsFrom?: string;
  changedSince?: string;
  all?: boolean;
  filter?: string;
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

/** One test file with today's single-file flags (`-f`, `--config`, `--version`, `--save`, `--saved`). */
async function runSingleTest(options: TestCommandOptions & { spec: string }, env: NodeJS.ProcessEnv): Promise<void> {
  assertTestTargetUsage({ hasYaml: options.file !== undefined, configurationId: options.config, version: options.version });
  const save = options.save === true;
  const saved = options.saved === true;
  if (save && saved) throw new ExitError(SAVE_AND_SAVED_MESSAGE, EXIT.USAGE);
  if ((save || saved) && options.file !== undefined) throw new ExitError(SAVED_NEEDS_VERSION_MESSAGE, EXIT.USAGE);
  if (save && options.version === undefined) throw new ExitError(SAVE_NEEDS_VERSION_NUMBER_MESSAGE, EXIT.USAGE);
  if (options.spec === "-" && options.file === "-") throw new ExitError(ONE_STDIN_MESSAGE, EXIT.USAGE);

  const specText = await readInput(options.spec);
  if (hasTests(specText)) throw new ExitError(MULTI_TEST_TARGET_MESSAGE, EXIT.USAGE);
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

/** Whether a test file's text has `tests:` (several tests): today's single-file flags don't take one. */
function hasTests(text: string): boolean {
  try {
    const raw: unknown = parse(text, { logLevel: "error" });
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) && "tests" in raw;
  } catch {
    // Not YAML: parseTestSpec says so, by line and column.
    return false;
  }
}

/** A path as shown: from the repo's root (or the working folder), with forward slashes. */
function shownPath(displayRoot: string, absolutePath: string): string {
  return relative(displayRoot, absolutePath).split(sep).join("/");
}

/** The test files named: arguments, `--spec`, and `--specs-from`'s lines (blank lines skipped). */
async function namedFiles(options: TestCommandOptions): Promise<string[]> {
  const files = [...(options.files ?? []), ...(options.spec === undefined ? [] : [options.spec])];
  if (options.specsFrom !== undefined) {
    if (options.specsFrom === "-" && files.includes("-")) throw new ExitError(ONE_STDIN_MESSAGE, EXIT.USAGE);
    const listed = (await readInput(options.specsFrom)).split(/\r?\n/).map((line) => line.trim());
    files.push(...listed.filter((line) => line !== ""));
  }
  if (files.filter((file) => file === "-").length > 1) throw new ExitError(ONE_STDIN_MESSAGE, EXIT.USAGE);
  return files;
}

/** `telflo test`: today's single test file, or a set of test files (named, changed since a ref, or all). */
export async function runTestCommand(options: TestCommandOptions, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const files = await namedFiles(options);
  const changedSince = options.changedSince;
  const all = options.all === true;
  const singleFileFlags = [options.file, options.config, options.version, options.save, options.saved].some((flag) => flag !== undefined);
  if (singleFileFlags) {
    if (files.length !== 1 || changedSince !== undefined || all) throw new ExitError(SINGLE_FILE_FLAGS_MESSAGE, EXIT.USAGE);
    return runSingleTest({ ...options, spec: files[0]! }, env);
  }
  const selections = (files.length > 0 ? 1 : 0) + (changedSince !== undefined ? 1 : 0) + (all ? 1 : 0);
  if (selections === 0) throw new ExitError(CHOOSE_WHAT_TO_TEST_MESSAGE, EXIT.USAGE);
  if (selections > 1) throw new ExitError(ONE_SELECTION_MESSAGE, EXIT.USAGE);
  if (options.output !== undefined) {
    let isFile = false;
    try {
      isFile = !statSync(options.output).isDirectory();
    } catch {
      // Not there yet: the folder is made once the runs end.
    }
    if (isFile) throw new ExitError(OUTPUT_FOLDER_MESSAGE, EXIT.USAGE);
  }

  // What runs, before any login (a missing repo or ref, a file that can't be read: exit 2).
  const cwd = process.cwd();
  const forcedAll = changedSince !== undefined && env.TELFLO_TEST_ALL?.trim().toLowerCase() === "true";
  const root = await gitRoot(cwd);
  if (files.length === 0 && root === null) throw new ExitError(NOT_A_REPOSITORY_MESSAGE, EXIT.USAGE);
  const displayRoot = root ?? cwd;
  const context: RunContext = { mode: files.length > 0 ? "paths" : all || forcedAll ? "all" : "changed", unmatched: [], removed: [] };
  let paths: string[];
  if (files.length > 0) {
    paths = files;
  } else {
    const index = await indexTestFiles(root!, await listFiles(root!));
    if (context.mode === "all") {
      if (forcedAll) {
        context.forcedAll = true;
        writeNote(TESTING_ALL_LINE);
      }
      paths = index.map((file) => join(root!, file.path));
    } else {
      context.ref = changedSince!;
      const selection = selectTestFiles(index, await changesSince(root!, changedSince!));
      context.unmatched = selection.unmatched;
      context.removed = selection.removed;
      paths = selection.selected.map((path) => join(root!, path));
    }
  }
  const inputs: TestFileInput[] = [];
  for (const path of paths) {
    const source = await readInput(path);
    if (path === "-") inputs.push({ path: "-", absolutePath: cwd, source, baseFolder: cwd });
    else {
      const absolutePath = resolve(cwd, path);
      inputs.push({ path: shownPath(displayRoot, absolutePath), absolutePath, source, baseFolder: dirname(absolutePath) });
    }
  }

  const empty = { configs: [], tests: [], fileErrors: [] };
  if (inputs.length === 0) {
    const hints = [...context.unmatched.map((path) => NO_TEST_CONFIGURATION_LINE(cell(path))), ...context.removed.map((path) => REMOVED_LINE(cell(path)))];
    emit(reportDocument(empty, context), () => [NOTHING_TO_TEST_LINE, ...hints].join("\n"));
    return;
  }

  const clock = testRunClock();
  const client = requireClient(env, { sleep: (milliseconds) => clock.sleep(milliseconds), now: () => clock.now() });
  const report = await checkTestFiles(client, inputs, {
    displayRoot,
    filter: options.filter,
    collectorVersion: options.collectorVersion,
    distribution: options.distribution,
    timeoutSeconds: options.timeout,
    outputFolder: options.output === undefined ? undefined : resolve(cwd, options.output),
  });
  emit(reportDocument(report, context), () => renderReport(report, context));
  const code = exitCodeOf(report);
  if (code === EXIT.FAILED) throw new ExitError(TEST_FILES_FAILED_MESSAGE, EXIT.FAILED, "test_files_failed");
  if (code === EXIT.API) throw new ExitError(TEST_FILES_NOT_CHECKED_MESSAGE, EXIT.API, "test_files_not_checked");
}

export function registerTestCommand(program: Command): void {
  program
    .command("test")
    .description("Run test files (samples and OTTL rules) in the sandbox: named, changed since a Git ref, or all")
    .argument("[files...]", "test files (*.test.yaml), or - for stdin")
    .option("--spec <file>", "a test file (the same as naming it), or - for stdin")
    .option("--specs-from <file>", "read test file paths from a file, one a line, or - for stdin")
    .option("--changed-since <ref>", "the test files a change since this Git ref touches (its test file, config or sample; uncommitted files count)")
    .option("--all", "every test file in the Git repository (TELFLO_TEST_ALL=true turns --changed-since into this)")
    .option("--filter <text>", "only the tests whose name holds this text (ignoring case)")
    .option("-f, --file <file>", "one single-test file: the configuration's YAML file, or - for stdin")
    .option("--config <id>", "one single-test file: a stored configuration to test; with -f, only its collector pin is used")
    .option("--version <n>", "the version to test (with --config; default the latest)", positiveInteger("--version"))
    .option("--collector-version <version>", "the collector version to run on (over the test file's and the pin's)")
    .option("--distribution <distribution>", "the collector distribution to run on (over the test file's and the pin's)")
    .option("--save", "save the spec's rules as the version's validation rules for its pipeline, then run them (needs --version; telflo config rules show reads them)")
    .option("--saved", "run the version's saved validation rules instead of the spec's")
    .option("--output <path>", "save the runs' output: a file for one test with -f or --config, else a folder (one file a test)")
    .option("--timeout <seconds>", "how long to wait for each run (default its duration and 120 s)", positiveInteger("--timeout"))
    .action((files: string[], options: TestCommandOptions) => runTestCommand({ ...options, files }));
}
