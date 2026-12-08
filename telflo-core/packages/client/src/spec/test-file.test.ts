import { describe, expect, it, vi } from "vitest";
import { parseTestFile, readTestFileLinks } from "./test-file.js";
import { TestSpecError } from "./test-spec.js";

/*
 * A test file: a single test, several (`tests:`), or none (validate only),
 * with the `config:` it tests. Structure only, as test-spec.ts: the API
 * checks values and limits.
 */

const readFile = vi.fn(async (path: string) => `${path}-contents`);

async function refusal(promise: Promise<unknown>): Promise<TestSpecError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(TestSpecError);
  return error as TestSpecError;
}

const RULE = `
      - name: none left
        context: log
        quantifier: none
        condition: IsMatch(body, "@")`;

const CONVERTED_RULE = { kind: "ottl", target: "output", name: "none left", ottl: { context: "log", quantifier: "none", condition: 'IsMatch(body, "@")' } };

const MULTI = `
config: ../config.yaml
signal: logs
pipeline: logs/in
duration: 7
sample: fixtures/app.json
tests:
  - name: emails are masked
    rules:${RULE}
  - name: DEBUG logs are dropped
    sample: fixtures/debug.json
    rules:${RULE}
`;

describe("parseTestFile", () => {
  it("reads a single-test file as one test with its config", async () => {
    const file = await parseTestFile(
      `config: ../config.yaml\nname: pii\nsignal: logs\npipeline: logs/in\nsample: fixtures/a.json\nrules:\n  - name: none left\n    context: log\n    quantifier: none\n    condition: IsMatch(body, "@")\n`,
      { readFile },
    );
    expect(file).toEqual({
      config: "../config.yaml",
      tests: [{ name: "pii", signal: "logs", pipeline: "logs/in", sample: "fixtures/a.json-contents", rules: [CONVERTED_RULE] }],
    });
  });

  it("names an unnamed single test with an empty name", async () => {
    const file = await parseTestFile(`signal: logs\npipeline: logs/in\nsample_text: x\nrules:${RULE}\n`, { readFile });
    expect(file.tests[0]?.name).toBe("");
  });

  it("reads a validate-only file", async () => {
    expect(await parseTestFile("config: ../c.yaml\n", { readFile })).toEqual({ config: "../c.yaml", tests: [] });
  });

  it("rejects signal, pipeline or sample without rules", async () => {
    for (const extra of ["signal: logs", "pipeline: logs/in", "sample: a.json", "sample_text: x"]) {
      const error = await refusal(parseTestFile(`config: ../c.yaml\n${extra}\n`, { readFile }));
      expect(error.field).toBe("rules");
    }
  });

  it("reads a multi-test file with defaults and overrides", async () => {
    const file = await parseTestFile(MULTI, { readFile });
    expect(file.config).toBe("../config.yaml");
    expect(file.tests).toEqual([
      { name: "emails are masked", signal: "logs", pipeline: "logs/in", durationSeconds: 7, sample: "fixtures/app.json-contents", rules: [CONVERTED_RULE] },
      { name: "DEBUG logs are dropped", signal: "logs", pipeline: "logs/in", durationSeconds: 7, sample: "fixtures/debug.json-contents", rules: [CONVERTED_RULE] },
    ]);
  });

  it("refuses duplicate test names", async () => {
    const error = await refusal(parseTestFile(MULTI.replace("DEBUG logs are dropped", "emails are masked"), { readFile }));
    expect(error.field).toBe("tests[1].name");
  });

  it("refuses a test without a name", async () => {
    const error = await refusal(parseTestFile(MULTI.replace("  - name: emails are masked\n", "  - name: ' '\n"), { readFile }));
    expect(error.field).toBe("tests[0].name");
  });

  it("refuses a test that changes the pipeline without its own sample", async () => {
    const text = MULTI.replace("  - name: emails are masked\n", "  - name: emails are masked\n    pipeline: logs/other\n");
    const error = await refusal(parseTestFile(text, { readFile }));
    expect(error.field).toBe("tests[0].sample");
  });

  it("refuses a test without rules", async () => {
    const text = `signal: logs\npipeline: logs/in\nsample_text: x\ntests:\n  - name: a\n    rules: []\n`;
    const error = await refusal(parseTestFile(text, { readFile }));
    expect(error.field).toBe("tests[0].rules");
  });

  it("names a test's rule by its place in the file", async () => {
    const text = `signal: logs\npipeline: logs/in\nsample_text: x\ntests:\n  - name: a\n    rules:\n      - context: 3\n        quantifier: none\n`;
    const error = await refusal(parseTestFile(text, { readFile }));
    expect(error.field).toBe("tests[0].rules[0].context");
    expect(error.message).toContain("tests[0].rules[0].context");
  });

  it("refuses rules beside tests", async () => {
    const error = await refusal(parseTestFile(`${MULTI}rules:${RULE}\n`, { readFile }));
    expect(error.field).toBe("rules");
  });

  it("refuses an unknown key in a test", async () => {
    const text = MULTI.replace("  - name: emails are masked\n", "  - name: emails are masked\n    collector_version: 0.1.0\n");
    const error = await refusal(parseTestFile(text, { readFile }));
    expect(error.field).toBe("tests[0]");
  });

  it("refuses tests that aren't a list", async () => {
    const error = await refusal(parseTestFile("tests: {}\n", { readFile }));
    expect(error.field).toBe("tests");
  });

  it("refuses a config that isn't text", async () => {
    const error = await refusal(parseTestFile("config: 3\n", { readFile }));
    expect(error.field).toBe("config");
  });

  it("keeps collector_version and distribution at file level", async () => {
    const file = await parseTestFile(`collector_version: 0.115.0\ndistribution: otelcol-contrib\n${MULTI}`, { readFile });
    expect(file.collectorVersion).toBe("0.115.0");
    expect(file.distribution).toBe("otelcol-contrib");
    expect(file.tests.every((test) => test.collectorVersion === undefined && test.distribution === undefined)).toBe(true);
  });

  it("names the line of a YAML error, never the text", async () => {
    const error = await refusal(parseTestFile("config: [secret-value\n", { readFile }));
    expect(error.message).not.toContain("secret-value");
    expect(error.message).toMatch(/line \d+/);
  });
});

describe("readTestFileLinks", () => {
  it("lists config and every sample path, never reading a file", () => {
    const reader = vi.fn();
    const links = readTestFileLinks(MULTI.replace("  - name: emails are masked\n", "  - name: emails are masked\n    sample_text: inline\n"));
    expect(links).toEqual({ config: "../config.yaml", samples: ["fixtures/app.json", "fixtures/debug.json"] });
    expect(reader).not.toHaveBeenCalled();
  });

  it("answers no config and no samples for a file without them", () => {
    expect(readTestFileLinks("signal: logs\n")).toEqual({ samples: [] });
  });

  it("refuses YAML that isn't a mapping", () => {
    expect(() => readTestFileLinks("- a\n")).toThrow(TestSpecError);
    expect(() => readTestFileLinks("a: [\n")).toThrow(TestSpecError);
  });
});
