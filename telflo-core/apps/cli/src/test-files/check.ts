/*
 * Configs of the repo's layout checked as one run (`telflo test` with test
 * files, `--changed-since` or `--all`): each config's config.yaml validated
 * and linted once, on the collector its telflo.json names, then the tests of
 * its test files run in the sandbox, TEST_CONCURRENCY at a time across all
 * configs. A config without tests is validated and linted only. Nothing is
 * written to Telflo: each test is a run of the config's text (a YAML run).
 *
 * A test file's config is always the layout's: `../config.yaml` and
 * `../telflo.json` from the test file's folder, whatever folder it's in.
 * `configsOfTestFiles` groups named test files that way.
 *
 * Each item ends as:
 *   - passed;
 *   - failed: a verdict on the repo's files (an invalid config, an OTTL
 *     expression that doesn't parse, a rule that fails, a run the collector
 *     failed, a test file that can't be read, a missing config.yaml, a
 *     missing or invalid telflo.json, or a request the API refused as
 *     such: 400, 413, 422);
 *   - not checked: no verdict (the server unavailable, a timeout, a rate
 *     limit outlasting the client's retries, anything unexpected);
 *   - skipped: not run because of another item (an invalid config's tests,
 *     a config whose telflo.json is missing or invalid).
 * The exit code is 1 if anything wasn't checked, else 4 if anything failed,
 * else 0. A 401 or 403 ends the whole check (exit 3): every later call
 * would meet it too.
 *
 * The collector is the flags' (`--collector-version`, `--distribution`),
 * else telflo.json's; a test file naming its own is refused. `filter` keeps
 * the tests whose name holds it, ignoring case; a config left with no test
 * isn't checked at all.
 *
 * Messages are the API's or the CLI's fixed words and paths: never a
 * config's, a sample's or a rule's text.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  parseStandardFile,
  parseTestFile,
  specRuleRefusal,
  StandardFileError,
  TelfloApiError,
  TestSpecError,
  type NamedTest,
  type StandardFile,
  type TestRun,
} from "@telflo/client";
import type { Client } from "../client.js";
import { namedResults, type NamedResult } from "../ops/test-results.js";
import { endingOf, EXIT, type ExitCode } from "../output.js";
import { CONFIG_FILE, STANDARD_FILE } from "./layout.js";
import { mapLimit } from "./pool.js";

export const TEST_CONCURRENCY = 4;
export const CONFIG_NOT_FOUND_MESSAGE = (path: string): string => `config not found: ${path}`;
export const STANDARD_FILE_NOT_FOUND_MESSAGE = (path: string): string => `telflo.json not found: ${path}`;
export const TEST_FILE_COLLECTOR_MESSAGE = "collector_version and distribution belong in telflo.json.";
export const CONFIG_INVALID_SKIP_MESSAGE = "not run: the config is invalid";
export const STANDARD_FILE_SKIP_MESSAGE = "not run: telflo.json is missing or invalid";

export type Outcome = "passed" | "failed" | "not_checked" | "skipped";

/** A test file to run: its text read by the caller; `baseFolder` (its folder; stdin's: the working one) resolves its samples. */
export interface TestFileInput {
  /** As shown: repo-relative, or as typed. */
  path: string;
  absolutePath: string;
  source: string;
  baseFolder: string;
}

/** A config of the layout: its folder (absolute) and the test files to run, none for a validation only. */
export interface ConfigInput {
  folder: string;
  testFiles: TestFileInput[];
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
  /** Its config.yaml, as shown. */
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

/** A test file read, its tests filtered. */
interface LoadedFile {
  input: TestFileInput;
  tests: NamedTest[];
}

/** A config ready to check: its text, its standard file (or why it has none), its test files. */
interface ConfigWork {
  path: string;
  yaml: string;
  standard: StandardFile | { error: string };
  collectorVersion?: string;
  distribution?: string;
  files: LoadedFile[];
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

/** Named test files as configs of the layout: each grouped under the folder above its own, in the order first named. */
export function configsOfTestFiles(files: readonly TestFileInput[]): ConfigInput[] {
  const byFolder = new Map<string, ConfigInput>();
  for (const file of files) {
    const folder = dirname(file.baseFolder);
    const config = byFolder.get(folder) ?? { folder, testFiles: [] };
    config.testFiles.push(file);
    byFolder.set(folder, config);
  }
  return [...byFolder.values()];
}

async function load(input: TestFileInput, filter: string | undefined): Promise<LoadedFile | { error: string }> {
  try {
    const file = await parseTestFile(input.source, { readFile: (path) => readFile(resolve(input.baseFolder, path), "utf8") });
    if (file.collectorVersion !== undefined || file.distribution !== undefined) return { error: TEST_FILE_COLLECTOR_MESSAGE };
    const named = file.tests.map((test) => (test.name === "" ? { ...test, name: stemOf(input) } : test));
    return { input, tests: filter === undefined ? named : named.filter((test) => test.name.toLowerCase().includes(filter)) };
  } catch (error) {
    if (error instanceof TestSpecError) return { error: error.message.replace(/^test spec: /, "") };
    throw error;
  }
}

async function readStandardFile(folder: string, displayRoot: string): Promise<StandardFile | { error: string }> {
  const path = join(folder, STANDARD_FILE);
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch {
    return { error: STANDARD_FILE_NOT_FOUND_MESSAGE(shown(displayRoot, path)) };
  }
  try {
    return parseStandardFile(source);
  } catch (error) {
    if (error instanceof StandardFileError) return { error: error.message };
    throw error;
  }
}

async function validateAndLint(client: Client, work: ConfigWork): Promise<Pick<ConfigResult, "validation" | "lint">> {
  if ("error" in work.standard) return { validation: { outcome: "failed", message: work.standard.error }, lint: { outcome: "skipped" } };
  const collector = {
    ...(work.collectorVersion === undefined ? {} : { collectorVersion: work.collectorVersion }),
    ...(work.distribution === undefined ? {} : { distribution: work.distribution }),
  };
  let validation: ConfigResult["validation"];
  try {
    const verdict = await client.api.validation.validate({ yaml: work.yaml, ...collector });
    validation = verdict.valid
      ? { outcome: "passed", collectorVersion: verdict.collectorVersion }
      : { outcome: "failed", collectorVersion: verdict.collectorVersion, errors: verdict.errors };
  } catch (error) {
    validation = outcomeOf(error);
  }
  let lint: ConfigResult["lint"];
  try {
    const result = await client.api.ottl.lint({ yaml: work.yaml });
    const invalid = result.items.filter((item) => !item.valid).length;
    lint = { outcome: result.valid ? "passed" : "failed", checked: result.checked, invalid };
  } catch (error) {
    lint = outcomeOf(error);
  }
  return { validation, lint };
}

async function runOne(client: Client, work: ConfigWork, file: LoadedFile, test: NamedTest, options: CheckOptions): Promise<TestResult> {
  const base: TestResult = { file: file.input.path, name: test.name, config: work.path, outcome: "passed" };
  let run: TestRun;
  try {
    const started = await client.workflows.runTests({
      spec: test,
      collector: { collectorVersion: work.collectorVersion, distribution: work.distribution },
      source: { yaml: work.yaml },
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

export async function checkConfigs(client: Client, configs: readonly ConfigInput[], options: CheckOptions): Promise<CheckReport> {
  const report: CheckReport = { configs: [], tests: [], fileErrors: [] };
  const filter = options.filter?.toLowerCase();
  const stems = new Map<string, string>();

  const works: ConfigWork[] = [];
  for (const config of configs) {
    const files: LoadedFile[] = [];
    for (const input of config.testFiles) {
      const loaded = await load(input, filter);
      if ("error" in loaded) report.fileErrors.push({ file: input.path, message: loaded.error });
      else if (filter === undefined || loaded.tests.length > 0) files.push(loaded);
      stems.set(input.path, stemOf(input));
    }
    // A filter that leaves a config no test leaves it out (a validation only too).
    if (filter !== undefined && files.length === 0) continue;

    const configPath = join(config.folder, CONFIG_FILE);
    const path = shown(options.displayRoot, configPath);
    let yaml: string;
    try {
      yaml = await readFile(configPath, "utf8");
    } catch {
      const missing = CONFIG_NOT_FOUND_MESSAGE(path);
      if (files.length === 0 && config.testFiles.length === 0) report.fileErrors.push({ file: path, message: missing });
      for (const file of files) report.fileErrors.push({ file: file.input.path, message: missing });
      continue;
    }
    const standard = await readStandardFile(config.folder, options.displayRoot);
    const work: ConfigWork = { path, yaml, standard, files };
    const collectorVersion = options.collectorVersion ?? ("error" in standard ? undefined : standard.collectorVersion);
    const distribution = options.distribution ?? ("error" in standard ? undefined : standard.distribution);
    if (collectorVersion !== undefined) work.collectorVersion = collectorVersion;
    if (distribution !== undefined) work.distribution = distribution;
    works.push(work);
  }

  const checked = await mapLimit(works, TEST_CONCURRENCY, (work) => validateAndLint(client, work));
  report.configs = works.map((work, index) => ({ path: work.path, ...checked[index]!, testFiles: work.files.map((file) => file.input.path) }));

  const jobs = works.flatMap((work, index) => work.files.flatMap((file) => file.tests.map((test) => ({ work, file, test, validation: checked[index]!.validation }))));
  report.tests = await mapLimit(jobs, TEST_CONCURRENCY, async ({ work, file, test, validation }): Promise<TestResult> => {
    const skipped = (message: string): TestResult => ({ file: file.input.path, name: test.name, config: work.path, outcome: "skipped", message });
    if ("error" in work.standard) return skipped(STANDARD_FILE_SKIP_MESSAGE);
    if (validation.outcome === "failed") return skipped(CONFIG_INVALID_SKIP_MESSAGE);
    return runOne(client, work, file, test, options);
  });

  if (options.outputFolder !== undefined) await saveOutputs(client, report.tests, stems, options.outputFolder);
  return report;
}

/** 1 if anything wasn't checked, else 4 if anything failed (a test file or config with errors too), else 0. */
export function exitCodeOf(report: CheckReport): ExitCode {
  const outcomes = [
    ...report.configs.flatMap((config) => [config.validation.outcome, config.lint.outcome]),
    ...report.tests.map((test) => test.outcome),
  ];
  if (outcomes.includes("not_checked")) return EXIT.API;
  if (outcomes.includes("failed") || report.fileErrors.length > 0) return EXIT.FAILED;
  return EXIT.OK;
}
