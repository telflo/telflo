import { parse, YAMLParseError } from "yaml";
import { normalizeTestSpec, TestSpecError, type ParseTestSpecOptions, type TestSpec } from "./test-spec.js";

/*
 * A test file: what `telflo test` reads from a repo. It names the collector
 * config it tests (`config:`, a path the caller resolves against the file's
 * folder) and holds one test, several, or none:
 *
 *   config: ../config.yaml          # one config a file
 *   collector_version: 0.115.0      # optional, once a file
 *   signal: logs                    # the tests' defaults:
 *   pipeline: logs/in               #   signal, pipeline, duration,
 *   sample: fixtures/app.json       #   sample or sample_text
 *   tests:
 *     - name: emails are masked     # required, unique in the file
 *       rules: [...]
 *     - name: DEBUG logs are dropped
 *       sample: fixtures/debug.json # its own sample (needed when it
 *       rules: [...]                #   changes the pipeline or signal)
 *
 * Without `tests:`, a file with `rules:` is one test (test-spec.ts's
 * format), and a file with neither only validates and lints its config: it
 * then takes no signal, pipeline or sample, so a test that lost its rules
 * isn't silently a validation.
 *
 * As test-spec.ts: only the structure is checked, errors name the field
 * (`tests[1].rules[0].context`) and never the file's text.
 */

/** A test of the file, named: its own name, the file's `name` for a single test, or "" (the caller names it). */
export interface NamedTest extends TestSpec {
  name: string;
}

export interface TestFile {
  /** `config:` as written: a path, resolved by the caller. */
  config?: string;
  collectorVersion?: string;
  distribution?: string;
  /** None: the file only validates and lints its config. */
  tests: NamedTest[];
}

/** The paths a file points to, as written: what a change to the repo is matched against. */
export interface TestFileLinks {
  config?: string;
  samples: string[];
}

/** The keys a test of `tests:` takes. */
const TEST_KEYS = new Set(["name", "rules", "pipeline", "signal", "duration", "sample", "sample_text"]);
/** The keys that make a test run: without rules or tests, a file takes none of them. */
const RUN_KEYS = ["signal", "pipeline", "sample", "sample_text"];
/** The defaults a file gives its tests. */
const DEFAULT_KEYS = ["signal", "pipeline", "duration", "sample", "sample_text"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseYaml(source: string): Record<string, unknown> {
  let raw: unknown;
  try {
    // `logLevel: "error"`: the library's warnings quote the source line; none is raised.
    raw = parse(source, { logLevel: "error" });
  } catch (error) {
    const position = error instanceof YAMLParseError ? error.linePos?.[0] : undefined;
    throw new TestSpecError(position === undefined ? "invalid YAML." : `invalid YAML at line ${position.line}, column ${position.col}.`);
  }
  if (!isRecord(raw)) throw new TestSpecError("must be a YAML mapping.");
  return raw;
}

function optionalText(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TestSpecError(`${key} must be text.`, key);
  return value;
}

/** A test's error, its field placed under `tests[index]`. */
function underTest(error: unknown, index: number): unknown {
  if (!(error instanceof TestSpecError)) return error;
  const place = `tests[${index}]`;
  const words = error.message.replace(/^test spec: /, "");
  if (error.field === undefined) return new TestSpecError(`${place}: ${words}`, place, { cause: error });
  const field = `${place}.${error.field}`;
  return new TestSpecError(words.replace(error.field, field), field, { cause: error });
}

async function multiTests(raw: Record<string, unknown>, options: Pick<ParseTestSpecOptions, "readFile">): Promise<NamedTest[]> {
  if (!Array.isArray(raw.tests)) throw new TestSpecError("tests must be a list of tests.", "tests");
  if (raw.rules !== undefined) throw new TestSpecError("rules go inside each test when a file has tests.", "rules");
  const names = new Set<string>();
  const tests: NamedTest[] = [];
  for (const [index, entry] of (raw.tests as unknown[]).entries()) {
    const place = `tests[${index}]`;
    if (!isRecord(entry)) throw new TestSpecError(`${place} must be a mapping.`, place);
    if (Object.keys(entry).some((key) => !TEST_KEYS.has(key))) {
      throw new TestSpecError(`${place} has a field a test doesn't take (a test takes ${[...TEST_KEYS].join(", ")}).`, place);
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (name === "") throw new TestSpecError(`${place}.name is needed: each test has a name.`, `${place}.name`);
    if (names.has(name)) throw new TestSpecError(`${place}.name is used by another test in this file.`, `${place}.name`);
    names.add(name);
    const ownSample = entry.sample !== undefined || entry.sample_text !== undefined;
    if (!ownSample && (entry.pipeline !== undefined || entry.signal !== undefined)) {
      throw new TestSpecError(`${place}.sample is needed: a test that changes the pipeline or signal brings its own sample.`, `${place}.sample`);
    }
    if (!Array.isArray(entry.rules) || entry.rules.length === 0) {
      throw new TestSpecError(`${place}.rules must be a list of at least one rule.`, `${place}.rules`);
    }
    const merged: Record<string, unknown> = {};
    for (const key of DEFAULT_KEYS) {
      if (ownSample && (key === "sample" || key === "sample_text")) continue;
      if (raw[key] !== undefined) merged[key] = raw[key];
    }
    for (const key of ["pipeline", "signal", "duration", "sample", "sample_text", "rules"]) {
      if (entry[key] !== undefined) merged[key] = entry[key];
    }
    try {
      tests.push({ ...(await normalizeTestSpec(merged, options)), name });
    } catch (error) {
      throw underTest(error, index);
    }
  }
  return tests;
}

/** A test file's text, parsed and checked, its samples read (`readFile`, by the path as written). */
export async function parseTestFile(source: string, options: Pick<ParseTestSpecOptions, "readFile">): Promise<TestFile> {
  const raw = parseYaml(source);
  const file: TestFile = { tests: [] };
  const config = optionalText(raw, "config");
  if (config !== undefined) file.config = config;
  const collectorVersion = optionalText(raw, "collector_version");
  if (collectorVersion !== undefined) file.collectorVersion = collectorVersion;
  const distribution = optionalText(raw, "distribution");
  if (distribution !== undefined) file.distribution = distribution;

  if (raw.tests !== undefined) {
    file.tests = await multiTests(raw, options);
  } else if (raw.rules !== undefined) {
    const { collectorVersion: _version, distribution: _distribution, name, ...spec } = await normalizeTestSpec(raw, options);
    file.tests = [{ ...spec, name: name ?? "" }];
  } else if (RUN_KEYS.some((key) => raw[key] !== undefined)) {
    throw new TestSpecError("rules is needed: a file without rules only validates its config, so it takes no signal, pipeline or sample.", "rules");
  }
  return file;
}

/** The paths a test file points to, as written, its samples never read. Only YAML that isn't a mapping is refused. */
export function readTestFileLinks(source: string): TestFileLinks {
  const raw = parseYaml(source);
  const links: TestFileLinks = { samples: [] };
  if (typeof raw.config === "string") links.config = raw.config;
  if (typeof raw.sample === "string") links.samples.push(raw.sample);
  if (Array.isArray(raw.tests)) {
    for (const entry of raw.tests) {
      if (isRecord(entry) && typeof entry.sample === "string") links.samples.push(entry.sample);
    }
  }
  return links;
}
