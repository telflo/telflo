/*
 * A set of test files run as one check (`telflo test` with test files,
 * `--changed-since` or `--all`): each file read, the configs they point to
 * validated and linted once each, then every test run in the sandbox,
 * TEST_CONCURRENCY at a time across all of them. Nothing is written to
 * Telflo: each test is a run of the config's text (a YAML run).
 *
 * Each item ends as:
 *   - passed;
 *   - failed: a verdict on the repo's files (an invalid config, an OTTL
 *     expression that doesn't parse, a rule that fails, a run the collector
 *     failed, a test file that can't be read or whose config is missing,
 *     or a request the API refused as such: 400, 413, 422);
 *   - not checked: no verdict (the server unavailable, a timeout, a rate
 *     limit outlasting the client's retries, anything unexpected);
 *   - skipped: not run because of another item (an invalid config's tests,
 *     a config whose test files name different collector versions).
 * The exit code is 1 if anything wasn't checked, else 4 if anything failed,
 * else 0. A 401 or 403 ends the whole check (exit 3): every later call
 * would meet it too.
 *
 * A config's collector version and distribution are the flags', else the
 * one its test files agree on; files that disagree fail the config.
 * `filter` keeps the tests whose name holds it, ignoring case; a file left
 * with no test (a validate-only file too) isn't checked at all.
 *
 * Messages are the API's or the CLI's fixed words and paths: never a
 * config's, a sample's or a rule's text.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";
import { parseTestFile, specRuleRefusal, TelfloApiError, TestSpecError, type NamedTest, type TestRun } from "@telflo/client";
import type { Client } from "../client.js";
import { namedResults, type NamedResult } from "../commands/test.js";
import { endingOf, EXIT, type ExitCode } from "../output.js";
import { mapLimit } from "./pool.js";

export const TEST_CONCURRENCY = 4;
export const NO_CONFIG_LINE_MESSAGE = "has no config: line (the collector config it tests).";
export const CONFIG_NOT_FOUND_MESSAGE = (path: string): string => `config not found: ${path}`;
export const CONFIG_INVALID_SKIP_MESSAGE = "not run: the config is invalid";
export const CONFLICT_SKIP_MESSAGE = "not run: the config's test files disagree";
export const CONFLICTING_MESSAGE = (what: string, values: readonly string[]): string => `test files name different ${what}: ${values.join(", ")}`;

export type Outcome = "passed" | "failed" | "not_checked" | "skipped";

/** A test file to run: its text read by the caller; `baseFolder` resolves its `config:` and samples (stdin's: the working folder). */
export interface TestFileInput {
  /** As shown: repo-relative, or as typed. */
  path: string;
  absolutePath: string;
  source: string;
  baseFolder: string;
}

export interface CheckOptions {
  /** The folder paths are shown relative to: the repo's root, or the working folder. */
  displayRoot: string;
  filter?: string | undefined;
  collectorVersion?: string | undefined;
  distribution?: string | undefined;
  timeoutSeconds?: number | undefined;
  outputFolder?: string | undefined;
}

export interface ConfigResult {
  path: string;
  validation: {
    outcome: Outcome;
    message?: string;
    collectorVersion?: string;
    errors?: { message: string; componentPath: string | null }[];
  };
  lint: { outcome: Outcome; message?: string; checked?: number; invalid?: number };
  testFiles: string[];
}

export interface TestResult {
  file: string;
  name: string;
  config?: string;
  outcome: Outcome;
  message?: string;
  runId?: string;
  status?: TestRun["status"];
  results?: NamedResult[];
}

export interface CheckReport {
  configs: ConfigResult[];
  tests: TestResult[];
  fileErrors: { file: string; message: string }[];
}

/** A test file read: its tests (filtered) and its config's absolute path. */
interface LoadedFile {
  input: TestFileInput;
  configPath: string;
  collectorVersion?: string;
  distribution?: string;
  tests: NamedTest[];
}

/** A config and the files that test it. */
interface ConfigGroup {
  absolutePath: string;
  path: string;
  yaml: string;
  files: LoadedFile[];
  collectorVersion?: string;
  distribution?: string;
  /** Why its files can't run together, when they can't. */
  conflict?: string;
}

function shown(displayRoot: string, absolutePath: string): string {
  return relative(displayRoot, absolutePath).split(sep).join("/");
}

/** A file's name without `.test.yaml` (`stdin` for `-`): an unnamed single test's name, and its output file's. */
function stemOf(input: TestFileInput): string {
  return input.path === "-" ? "stdin" : basename(input.path).replace(/\.test\.ya?ml$/, "");
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "test";
}

/** A 401 or 403: the whole check ends, as any command would. */
function isAuthRefusal(error: unknown): boolean {
  return error instanceof TelfloApiError && (error.status === 401 || error.status === 403);
}

/** A refusal that is a verdict on the files (the request itself refused), or none. */
function isRefusalOfTheFiles(error: unknown): boolean {
  if (error instanceof TestSpecError) return true;
  return error instanceof TelfloApiError && [400, 413, 422].includes(error.status);
}

/** How an error ends an item: failed for a refusal of the files, else not checked; a 401 or 403 is rethrown. */
function outcomeOf(error: unknown): { outcome: Outcome; message: string } {
  if (isAuthRefusal(error)) throw error;
  return { outcome: isRefusalOfTheFiles(error) ? "failed" : "not_checked", message: endingOf(error).message };
}

/** The one value the files agree on, or a conflict naming them all. */
function agreed(values: readonly (string | undefined)[]): { value?: string; conflict?: string[] } {
  const distinct = [...new Set(values.filter((value): value is string => value !== undefined))].sort();
  if (distinct.length > 1) return { conflict: distinct };
  return distinct.length === 1 ? { value: distinct[0]! } : {};
}

async function load(input: TestFileInput, options: CheckOptions): Promise<LoadedFile | { error: string }> {
  try {
    const file = await parseTestFile(input.source, { readFile: (path) => readFile(resolve(input.baseFolder, path), "utf8") });
    if (file.config === undefined) return { error: NO_CONFIG_LINE_MESSAGE };
    const filter = options.filter?.toLowerCase();
    const named = file.tests.map((test) => (test.name === "" ? { ...test, name: stemOf(input) } : test));
    return {
      input,
      configPath: resolve(input.baseFolder, file.config),
      ...(file.collectorVersion === undefined ? {} : { collectorVersion: file.collectorVersion }),
      ...(file.distribution === undefined ? {} : { distribution: file.distribution }),
      tests: filter === undefined ? named : named.filter((test) => test.name.toLowerCase().includes(filter)),
    };
  } catch (error) {
    if (error instanceof TestSpecError) return { error: error.message.replace(/^test spec: /, "") };
    throw error;
  }
}

async function validateAndLint(client: Client, group: ConfigGroup): Promise<Pick<ConfigResult, "validation" | "lint">> {
  if (group.conflict !== undefined) return { validation: { outcome: "failed", message: group.conflict }, lint: { outcome: "skipped" } };
  const collector = {
    ...(group.collectorVersion === undefined ? {} : { collectorVersion: group.collectorVersion }),
    ...(group.distribution === undefined ? {} : { distribution: group.distribution }),
  };
  let validation: ConfigResult["validation"];
  try {
    const verdict = await client.api.validation.validate({ yaml: group.yaml, ...collector });
    validation = verdict.valid
      ? { outcome: "passed", collectorVersion: verdict.collectorVersion }
      : { outcome: "failed", collectorVersion: verdict.collectorVersion, errors: verdict.errors };
  } catch (error) {
    validation = outcomeOf(error);
  }
  let lint: ConfigResult["lint"];
  try {
    const result = await client.api.ottl.lint({ yaml: group.yaml });
    const invalid = result.items.filter((item) => !item.valid).length;
    lint = { outcome: result.valid ? "passed" : "failed", checked: result.checked, invalid };
  } catch (error) {
    lint = outcomeOf(error);
  }
  return { validation, lint };
}

async function runOne(client: Client, group: ConfigGroup, file: LoadedFile, test: NamedTest, options: CheckOptions): Promise<TestResult> {
  const base: TestResult = { file: file.input.path, name: test.name, config: group.path, outcome: "passed" };
  let run: TestRun;
  try {
    const started = await client.workflows.runTests({
      spec: test,
      collector: { collectorVersion: group.collectorVersion, distribution: group.distribution },
      source: { yaml: group.yaml },
    });
    base.runId = started.runId;
    const timeoutMs = options.timeoutSeconds === undefined ? started.waitTimeoutMs : options.timeoutSeconds * 1000;
    run = await client.workflows.waitForRun(started.runId, { timeoutMs });
  } catch (error) {
    // A refusal naming a rule (`rules.0.ottl.condition`) is the test's: specRuleRefusal words it by the rule's place.
    return { ...base, ...outcomeOf(specRuleRefusal(error) ?? error) };
  }
  const result: TestResult = { ...base, status: run.status, results: namedResults(run.validationResults) };
  if (run.status !== "succeeded") {
    result.outcome = "failed";
    if (run.errorMessage !== null) result.message = run.errorMessage;
  }
  return result;
}

/** Each test's output as `<file stem>--<test name>.txt` in the folder; a name taken gets `-2`, `-3`. */
async function saveOutputs(client: Client, tests: readonly TestResult[], stems: ReadonlyMap<string, string>, folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const taken = new Set<string>();
  for (const test of tests) {
    if (test.runId === undefined || test.status === undefined) continue;
    const stem = `${stems.get(test.file) ?? "test"}--${slug(test.name)}`;
    let name = `${stem}.txt`;
    for (let count = 2; taken.has(name); count += 1) name = `${stem}-${count}.txt`;
    taken.add(name);
    try {
      writeFileSync(join(folder, name), await client.api.testRuns.output(test.runId));
    } catch (error) {
      if (isAuthRefusal(error)) throw error;
      // A run with no output (a 404) or one that can't be saved: the result stands without it.
    }
  }
}

export async function checkTestFiles(client: Client, files: readonly TestFileInput[], options: CheckOptions): Promise<CheckReport> {
  const report: CheckReport = { configs: [], tests: [], fileErrors: [] };

  const loaded: LoadedFile[] = [];
  for (const input of files) {
    const file = await load(input, options);
    if ("error" in file) report.fileErrors.push({ file: input.path, message: file.error });
    else if (options.filter === undefined || file.tests.length > 0) loaded.push(file);
  }

  const groups = new Map<string, ConfigGroup>();
  for (const file of loaded) {
    const existing = groups.get(file.configPath);
    if (existing !== undefined) existing.files.push(file);
    else groups.set(file.configPath, { absolutePath: file.configPath, path: shown(options.displayRoot, file.configPath), yaml: "", files: [file] });
  }
  for (const group of [...groups.values()]) {
    try {
      group.yaml = await readFile(group.absolutePath, "utf8");
    } catch {
      for (const file of group.files) report.fileErrors.push({ file: file.input.path, message: CONFIG_NOT_FOUND_MESSAGE(group.path) });
      groups.delete(group.absolutePath);
      continue;
    }
    const version = agreed(group.files.map((file) => file.collectorVersion));
    const distribution = agreed(group.files.map((file) => file.distribution));
    if (options.collectorVersion === undefined && version.conflict !== undefined) group.conflict = CONFLICTING_MESSAGE("collector versions", version.conflict);
    else if (options.distribution === undefined && distribution.conflict !== undefined) group.conflict = CONFLICTING_MESSAGE("distributions", distribution.conflict);
    const collectorVersion = options.collectorVersion ?? version.value;
    const chosenDistribution = options.distribution ?? distribution.value;
    if (collectorVersion !== undefined) group.collectorVersion = collectorVersion;
    if (chosenDistribution !== undefined) group.distribution = chosenDistribution;
  }

  const ordered = [...groups.values()];
  const checked = await mapLimit(ordered, TEST_CONCURRENCY, (group) => validateAndLint(client, group));
  report.configs = ordered.map((group, index) => ({ path: group.path, ...checked[index]!, testFiles: group.files.map((file) => file.input.path) }));

  const jobs = ordered.flatMap((group, index) =>
    group.files.flatMap((file) => file.tests.map((test) => ({ group, file, test, validation: checked[index]!.validation }))),
  );
  report.tests = await mapLimit(jobs, TEST_CONCURRENCY, async ({ group, file, test, validation }) => {
    if (group.conflict !== undefined) return { file: file.input.path, name: test.name, config: group.path, outcome: "skipped", message: CONFLICT_SKIP_MESSAGE };
    if (validation.outcome === "failed") {
      return { file: file.input.path, name: test.name, config: group.path, outcome: "skipped", message: CONFIG_INVALID_SKIP_MESSAGE };
    }
    return runOne(client, group, file, test, options);
  });

  if (options.outputFolder !== undefined) {
    const stems = new Map(loaded.map((file) => [file.input.path, stemOf(file.input)]));
    await saveOutputs(client, report.tests, stems, options.outputFolder);
  }
  return report;
}

/** 1 if anything wasn't checked, else 4 if anything failed (a test file that couldn't be read too), else 0. */
export function exitCodeOf(report: CheckReport): ExitCode {
  const outcomes = [
    ...report.configs.flatMap((config) => [config.validation.outcome, config.lint.outcome]),
    ...report.tests.map((test) => test.outcome),
  ];
  if (outcomes.includes("not_checked")) return EXIT.API;
  if (outcomes.includes("failed") || report.fileErrors.length > 0) return EXIT.FAILED;
  return EXIT.OK;
}
