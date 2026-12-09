import { parse, YAMLParseError } from "yaml";
import type { components } from "../generated/openapi.js";

/*
 * A test spec: the YAML file a tool reads for a test run (the Telflo CLI's
 * `telflo test`), turned into what `POST /test-runs` takes. The format is
 * the client's own; the API takes only its JSON.
 *
 *   name: Drop debug logs           # optional, never sent
 *   signal: logs
 *   pipeline: logs/in
 *   duration: 5                     # seconds, optional
 *   collector_version: 0.115.0      # optional
 *   distribution: otelcol-contrib   # optional
 *   sample: ./sample.json           # a file, read by the caller's readFile,
 *   # sample_text: '{...}'          #   or the text itself: exactly one
 *   rules:
 *     - name: no debug logs
 *       context: log
 *       quantifier: none
 *       condition: severity_text == "DEBUG"
 *     - context: log
 *       quantifier: distinct
 *       expression: attributes["service"]
 *       count: { operator: gte, value: 2 }
 *
 * Here only the structure is checked: what is a mapping, a list, text or a
 * number, and which keys a rule takes. Every allowed value and limit (a
 * signal, a context for the signal, a quantifier's fields, the lengths,
 * how many rules, the sample's size, the duration's range) is the API's,
 * which answers 400 or 413 naming the field: nothing here copies them.
 *
 * Errors are TestSpecError, naming the field (`rules[0].context`), never
 * the spec's text: a spec's sample and rules are configuration text. A YAML
 * error names its line and column only.
 */

/** A rule as `POST /test-runs` takes it (an OTTL rule on the output). */
export type TestSpecRule = components["schemas"]["ValidationRuleInput"];

export interface TestSpec {
  /** A display name: read, never sent. */
  name?: string;
  signal: string;
  pipeline: string;
  /** The run's seconds (`durationSeconds`); the API's default when left out. */
  durationSeconds?: number;
  collectorVersion?: string;
  distribution?: string;
  sample: string;
  rules: TestSpecRule[];
}

export interface ParseTestSpecOptions {
  /** Reads a `sample:` file, by the path as the spec writes it: the caller resolves it (against the spec's folder). */
  readFile: (path: string) => Promise<string> | string;
  /** A run of the version's saved rules: no `rules` is no rules (any given are still read). */
  allowMissingRules?: boolean;
  /** Rules saved, nothing run: no sample is needed, and one given is neither read nor checked (`sample` is ""). */
  withoutSample?: boolean;
}

/** A spec the client can't read, naming the field. */
export class TestSpecError extends Error {
  constructor(
    message: string,
    /** The field (`rules[0].context`), or undefined for the spec as a whole. */
    readonly field: string | undefined = undefined,
    /** The API's refusal it names (specRuleRefusal), when it came from one. */
    options?: { cause: unknown },
  ) {
    super(`test spec: ${message}`, options);
    this.name = "TestSpecError";
  }
}

/** The keys a rule takes, and a count. */
const RULE_KEYS = new Set(["name", "context", "quantifier", "condition", "expression", "count"]);
const COUNT_KEYS = new Set(["operator", "value", "value2"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A rule's place, as the messages name it: `rules[0]`, `rules[0].context`. */
export function rulePlace(index: number, field?: string): string {
  return field === undefined ? `rules[${index}]` : `rules[${index}].${field}`;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TestSpecError(`${field} must be text.`, field);
  return value;
}

function count(value: unknown, index: number): components["schemas"]["ValidationRuleCount"] {
  const field = rulePlace(index, "count");
  if (!isRecord(value)) throw new TestSpecError(`${field} must be a mapping of operator, value and (for between) value2.`, field);
  if (Object.keys(value).some((key) => !COUNT_KEYS.has(key))) throw new TestSpecError(`${field} takes operator, value and value2 only.`, field);
  const numberAt = (key: string): number => {
    const found = value[key];
    if (typeof found !== "number") throw new TestSpecError(`${field}.${key} must be a number.`, `${field}.${key}`);
    return found;
  };
  // The operator's allowed values are the API's.
  const result = { operator: text(value.operator, `${field}.operator`), value: numberAt("value") } as components["schemas"]["ValidationRuleCount"];
  if (value.value2 !== undefined) result.value2 = numberAt("value2");
  return result;
}

/** One spec rule as the API's OTTL rule: its keys known, each the right type; the API checks the rest. */
export function convertRule(raw: unknown, index: number): TestSpecRule {
  if (!isRecord(raw)) throw new TestSpecError(`${rulePlace(index)} must be a mapping.`, rulePlace(index));
  if (Object.keys(raw).some((key) => !RULE_KEYS.has(key))) {
    throw new TestSpecError(`${rulePlace(index)} has a field a rule doesn't take (a rule takes ${[...RULE_KEYS].join(", ")}).`, rulePlace(index));
  }
  // The context's and the quantifier's allowed values are the API's.
  const ottl = {
    context: text(raw.context, rulePlace(index, "context")),
    quantifier: text(raw.quantifier, rulePlace(index, "quantifier")),
  } as components["schemas"]["ValidationRuleOttl"];
  if (raw.condition !== undefined) ottl.condition = text(raw.condition, rulePlace(index, "condition"));
  if (raw.expression !== undefined) ottl.expression = text(raw.expression, rulePlace(index, "expression"));
  if (raw.count !== undefined) ottl.count = count(raw.count, index);
  const rule: TestSpecRule = { kind: "ottl", target: "output", ottl };
  if (raw.name !== undefined) {
    const name = text(raw.name, rulePlace(index, "name")).trim();
    if (name !== "") rule.name = name;
  }
  return rule;
}

async function sampleOf(raw: Record<string, unknown>, readFile: ParseTestSpecOptions["readFile"]): Promise<string> {
  const hasPath = typeof raw.sample === "string";
  const hasText = typeof raw.sample_text === "string";
  if (hasPath === hasText) throw new TestSpecError("give exactly one of sample (a file) and sample_text.", "sample");
  if (hasText) return raw.sample_text as string;
  try {
    return await readFile(raw.sample as string);
  } catch {
    // Never the reader's own words: they can name the path.
    throw new TestSpecError("can't read the sample file.", "sample");
  }
}

/** An already-parsed spec, its structure checked, its sample read and its rules converted. */
export async function normalizeTestSpec(raw: unknown, options: ParseTestSpecOptions): Promise<TestSpec> {
  if (!isRecord(raw)) throw new TestSpecError("must be a YAML mapping.");
  const signal = text(raw.signal, "signal");
  const pipeline = typeof raw.pipeline === "string" ? raw.pipeline.trim() : "";
  if (pipeline === "") throw new TestSpecError("pipeline is needed (e.g. logs/in).", "pipeline");

  const spec: TestSpec = { signal, pipeline, sample: "", rules: [] };
  if (raw.duration !== undefined) {
    if (typeof raw.duration !== "number") throw new TestSpecError("duration must be a number of seconds.", "duration");
    spec.durationSeconds = raw.duration;
  }
  if (raw.name !== undefined) {
    const name = text(raw.name, "name").trim();
    if (name !== "") spec.name = name;
  }
  if (raw.collector_version !== undefined) spec.collectorVersion = text(raw.collector_version, "collector_version");
  if (raw.distribution !== undefined) spec.distribution = text(raw.distribution, "distribution");

  if (options.withoutSample !== true) spec.sample = await sampleOf(raw, options.readFile);

  const rawRules = raw.rules === undefined && options.allowMissingRules === true ? [] : raw.rules;
  if (!Array.isArray(rawRules)) throw new TestSpecError("rules must be a list of rules.", "rules");
  spec.rules = rawRules.map((rule: unknown, index) => convertRule(rule, index));
  return spec;
}

/** A spec file's text, parsed and checked. A YAML error names its line and column only (never the text). */
export async function parseTestSpec(source: string, options: ParseTestSpecOptions): Promise<TestSpec> {
  let raw: unknown;
  try {
    // `logLevel: "error"`: the library's warnings quote the source line; none is raised.
    raw = parse(source, { logLevel: "error" });
  } catch (error) {
    const position = error instanceof YAMLParseError ? error.linePos?.[0] : undefined;
    throw new TestSpecError(position === undefined ? "invalid YAML." : `invalid YAML at line ${position.line}, column ${position.col}.`);
  }
  return normalizeTestSpec(raw, options);
}
