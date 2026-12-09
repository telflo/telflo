import { describe, expect, it, vi } from "vitest";
import { splitExpressions } from "./expressions.js";
import { parse } from "yaml";
import { convertRule, normalizeTestSpec, parseTestSpec, TestSpecError } from "./test-spec.js";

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
  it("converts a spec to the run's fields and the API's OTTL rules, reading the sample through readFile [2.31, 2.34, 2.37, 2.39]", async () => {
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

  it("takes sample_text as the sample itself, reading no file [2.31]", async () => {
    const read = vi.fn(async () => "never");
    const spec = await parseTestSpec("signal: logs\npipeline: logs\nsample_text: '{}'\nrules: []\n", { readFile: read });

    expect(spec.sample).toBe("{}");
    expect(read).not.toHaveBeenCalled();
  });

  it("leaves allowed values and limits to the API: an unknown context, quantifier or signal passes as written [2.33]", async () => {
    const spec = await parseTestSpec(
      "signal: nothing\npipeline: x\nduration: 999\nsample_text: a\nrules:\n  - context: galaxy\n    quantifier: some\n",
      { readFile },
    );

    expect(spec).toMatchObject({ signal: "nothing", durationSeconds: 999, rules: [{ ottl: { context: "galaxy", quantifier: "some" } }] });
  });

  it("reads no rules as none only for a run of saved rules [2.42]", async () => {
    const text = "signal: logs\npipeline: logs\nsample_text: a\n";

    expect((await parseTestSpec(text, { readFile, allowMissingRules: true })).rules).toEqual([]);
    expect((await refusal(parseTestSpec(text, { readFile }))).field).toBe("rules");
  });

  it("[12.3] withoutSample: no sample needed, and one given is neither read nor checked", async () => {
    readFile.mockClear();
    const rules = "rules:\n  - context: log\n    quantifier: any\n    condition: body != nil\n";
    const none = await parseTestSpec(`signal: logs\npipeline: logs\n${rules}`, { readFile, withoutSample: true });
    expect(none).toMatchObject({ signal: "logs", pipeline: "logs", sample: "" });
    expect(none.rules).toHaveLength(1);
    const both = await parseTestSpec(`signal: logs\npipeline: logs\nsample: a.json\nsample_text: b\n${rules}`, { readFile, withoutSample: true });
    expect(both.sample).toBe("");
    expect(readFile).not.toHaveBeenCalled();
    expect((await refusal(parseTestSpec(`signal: logs\npipeline: logs\n${rules}`, { readFile }))).field).toBe("sample");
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
  ])("refuses %s, naming the field [2.32, 2.44]", async (_label, text, message) => {
    expect((await refusal(parseTestSpec(text, { readFile }))).message).toBe(message);
  });

  it("names a YAML error's line and column only, never the text [2.41]", async () => {
    const error = await refusal(parseTestSpec("signal: logs\npipeline: [secret\n", { readFile }));

    expect(error.message).toMatch(/^test spec: invalid YAML at line \d+, column \d+\.$/);
    expect(error.message).not.toContain("secret");
  });

  it("refuses a sample file the reader can't read in fixed words, never its path [2.40]", async () => {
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

describe("parseTestSpec, as the CLI's reader has it", () => {
  it("hands readFile the sample's path as written, for the tool to resolve [2.39]", async () => {
    const read = vi.fn(async () => "{}");

    await parseTestSpec("signal: logs\npipeline: logs\nsample: /abs/sample.json\nrules: []\n", { readFile: read });

    expect(read).toHaveBeenCalledWith("/abs/sample.json");
  });

  it("refuses neither sample nor sample_text [2.31]", async () => {
    expect((await refusal(parseTestSpec("signal: logs\npipeline: logs\nrules: []\n", { readFile }))).message).toBe(
      "test spec: give exactly one of sample (a file) and sample_text.",
    );
  });

  it.each(["just a string", "- a\n- b", "", "42"])("refuses %j as not a mapping [2.31]", async (text) => {
    expect((await refusal(parseTestSpec(text, { readFile }))).message).toBe("test spec: must be a YAML mapping.");
  });

  it.each([null, undefined, "text", 42, []])("normalizeTestSpec refuses %j as not a mapping [2.31]", async (raw) => {
    expect((await refusal(normalizeTestSpec(raw, { readFile }))).message).toBe("test spec: must be a YAML mapping.");
  });

  it("raises none of the YAML library's warnings: an unknown tag reaches neither stderr nor process warnings [2.41]", async () => {
    const tagged = "signal: logs\npipeline: !marker-tag logs/in\nsample_text: a\nrules: []\n";
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      // The library does warn on it by default: the test would see a regression.
      parse(tagged);
      expect(warnings.mock.calls.length > 0).toBe(true);
      warnings.mockClear();

      expect((await parseTestSpec(tagged, { readFile })).pipeline).toBe("logs/in");
      expect(warnings.mock.calls.length).toBe(0);
      expect(stderr.mock.calls.length).toBe(0);
    } finally {
      warnings.mockRestore();
      stderr.mockRestore();
    }
  });

  it("with saved rules allowed, still converts and checks any rules given [2.42]", async () => {
    const text = "signal: logs\npipeline: logs\nsample_text: a\nrules:\n  - context: log\n    quantifier: any\n    condition: 'true'\n";

    expect((await parseTestSpec(text, { readFile, allowMissingRules: true })).rules).toHaveLength(1);
    expect((await refusal(parseTestSpec(`${text}    other: 1\n`, { readFile, allowMissingRules: true }))).field).toBe("rules[0]");
  });
});

describe("convertRule", () => {
  it("trims a rule's name, leaves an empty one out, and keeps distinct's condition [2.37]", () => {
    expect(convertRule({ name: "  each  ", context: "log", quantifier: "all", condition: "body != nil" }, 0)).toEqual({
      kind: "ottl",
      target: "output",
      name: "each",
      ottl: { context: "log", quantifier: "all", condition: "body != nil" },
    });
    expect(convertRule({ name: "  ", context: "span", quantifier: "count", condition: "true", count: { operator: "gte", value: 1 } }, 0)).toEqual({
      kind: "ottl",
      target: "output",
      ottl: { context: "span", quantifier: "count", condition: "true", count: { operator: "gte", value: 1 } },
    });
    const distinct = convertRule({ context: "log", quantifier: "distinct", expression: "body", condition: "x != nil", count: { operator: "gte", value: 1 } }, 0);
    expect(distinct.ottl?.condition).toBe("x != nil");
  });

  it("never quotes a rule's text or a key it doesn't know [2.32]", () => {
    const marker = "quoted-marker-31ab";
    for (const raw of [
      { [marker]: 1, context: "log", quantifier: "any", condition: "c" },
      { context: "log", quantifier: "count", condition: "c", count: { operator: "eq", value: 1, [marker]: 2 } },
      { context: "log", quantifier: "count", condition: "c", count: { operator: "eq", value: marker } },
      { name: 7, context: "log", quantifier: "any", condition: marker },
    ]) {
      let message = "";
      try {
        convertRule(raw, 0);
      } catch (error) {
        expect(error).toBeInstanceOf(TestSpecError);
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message.includes(marker)).toBe(false);
    }
  });
});

describe("splitExpressions", () => {
  it("takes one expression a line, trimmed, leaving out blank lines and # comments [2.45]", () => {
    expect(splitExpressions("  a == 1 \r\n\n# a comment\nb != 2\n   \n")).toEqual(["a == 1", "b != 2"]);
  });
});
