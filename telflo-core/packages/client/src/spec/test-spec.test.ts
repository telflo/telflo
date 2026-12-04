import { describe, expect, it, vi } from "vitest";
import { splitExpressions } from "./expressions.js";
import { parseTestSpec, TestSpecError } from "./test-spec.js";

/*
 * The test spec format: its structure read and converted to what
 * `POST /test-runs` takes. Allowed values and limits are the API's, so a
 * spec with an unknown context or too many rules passes here unchanged.
 */

const readFile = vi.fn(async (path: string) => `sample of ${path}`);

async function refusal(promise: Promise<unknown>): Promise<TestSpecError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(TestSpecError);
  return error as TestSpecError;
}

const SPEC = `
name: Drop debug logs
signal: logs
pipeline: " logs/in "
duration: 5
collector_version: 0.115.0
distribution: otelcol-contrib
sample: ./sample.json
rules:
  - name: " no debug logs "
    context: log
    quantifier: none
    condition: severity_text == "DEBUG"
  - context: log
    quantifier: distinct
    expression: attributes["service"]
    count: { operator: between, value: 2, value2: 5 }
`;

describe("parseTestSpec", () => {
  it("converts a spec to the run's fields and the API's OTTL rules, reading the sample through readFile", async () => {
    expect(await parseTestSpec(SPEC, { readFile })).toEqual({
      name: "Drop debug logs",
      signal: "logs",
      pipeline: "logs/in",
      durationSeconds: 5,
      collectorVersion: "0.115.0",
      distribution: "otelcol-contrib",
      sample: "sample of ./sample.json",
      rules: [
        {
          kind: "ottl",
          target: "output",
          name: "no debug logs",
          ottl: { context: "log", quantifier: "none", condition: 'severity_text == "DEBUG"' },
        },
        {
          kind: "ottl",
          target: "output",
          ottl: { context: "log", quantifier: "distinct", expression: 'attributes["service"]', count: { operator: "between", value: 2, value2: 5 } },
        },
      ],
    });
  });

  it("takes sample_text as the sample itself, reading no file", async () => {
    const read = vi.fn(async () => "never");
    const spec = await parseTestSpec("signal: logs\npipeline: logs\nsample_text: '{}'\nrules: []\n", { readFile: read });

    expect(spec.sample).toBe("{}");
    expect(read).not.toHaveBeenCalled();
  });

  it("leaves allowed values and limits to the API: an unknown context, quantifier or signal passes as written", async () => {
    const spec = await parseTestSpec(
      "signal: nothing\npipeline: x\nduration: 999\nsample_text: a\nrules:\n  - context: galaxy\n    quantifier: some\n",
      { readFile },
    );

    expect(spec).toMatchObject({ signal: "nothing", durationSeconds: 999, rules: [{ ottl: { context: "galaxy", quantifier: "some" } }] });
  });

  it("reads no rules as none only for a run of saved rules", async () => {
    const text = "signal: logs\npipeline: logs\nsample_text: a\n";

    expect((await parseTestSpec(text, { readFile, allowMissingRules: true })).rules).toEqual([]);
    expect((await refusal(parseTestSpec(text, { readFile }))).field).toBe("rules");
  });

  it.each<[string, string, string]>([
    ["a list", "- a\n", "test spec: must be a YAML mapping."],
    ["no pipeline", "signal: logs\nsample_text: a\nrules: []\n", "test spec: pipeline is needed (e.g. logs/in)."],
    ["a signal that isn't text", "signal: 1\npipeline: logs\nsample_text: a\nrules: []\n", "test spec: signal must be text."],
    ["both samples", "signal: logs\npipeline: logs\nsample: a\nsample_text: b\nrules: []\n", "test spec: give exactly one of sample (a file) and sample_text."],
    ["a duration that isn't a number", "signal: logs\npipeline: logs\nduration: soon\nsample_text: a\nrules: []\n", "test spec: duration must be a number of seconds."],
    ["a rule that isn't a mapping", "signal: logs\npipeline: logs\nsample_text: a\nrules: [x]\n", "test spec: rules[0] must be a mapping."],
    [
      "a rule with an unknown key",
      "signal: logs\npipeline: logs\nsample_text: a\nrules:\n  - context: log\n    quantifier: all\n    pattern: x\n",
      "test spec: rules[0] has a field a rule doesn't take (a rule takes name, context, quantifier, condition, expression, count).",
    ],
    [
      "a count with an unknown key",
      "signal: logs\npipeline: logs\nsample_text: a\nrules:\n  - context: log\n    quantifier: count\n    count: { operator: eq, value: 1, other: 2 }\n",
      "test spec: rules[0].count takes operator, value and value2 only.",
    ],
  ])("refuses %s, naming the field", async (_label, text, message) => {
    expect((await refusal(parseTestSpec(text, { readFile }))).message).toBe(message);
  });

  it("names a YAML error's line and column only, never the text", async () => {
    const error = await refusal(parseTestSpec("signal: logs\npipeline: [secret\n", { readFile }));

    expect(error.message).toMatch(/^test spec: invalid YAML at line \d+, column \d+\.$/);
    expect(error.message).not.toContain("secret");
  });

  it("refuses a sample file the reader can't read in fixed words, never its path", async () => {
    const error = await refusal(
      parseTestSpec("signal: logs\npipeline: logs\nsample: /private/path\nrules: []\n", {
        readFile: () => {
          throw new Error("ENOENT: /private/path");
        },
      }),
    );

    expect(error.message).toBe("test spec: can't read the sample file.");
  });
});

describe("splitExpressions", () => {
  it("takes one expression a line, trimmed, leaving out blank lines and # comments", () => {
    expect(splitExpressions("  a == 1 \r\n\n# a comment\nb != 2\n   \n")).toEqual(["a == 1", "b != 2"]);
  });
});
