/*
 * The checks, which store nothing: validate a YAML on a real collector, lint
 * OTTL. And the test runs: run a test spec's sample and rules in the
 * sandbox, then read a run.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import {
  parseTestSpec,
  RunTimedOut,
  specRuleRefusal,
  TelfloApiError,
  TelfloArgumentError,
  TestSpecError,
  type BodyOf,
  type ReplyOf,
  type RunTestsInput,
  type TestRun,
} from "@telflo/client";
import { z } from "zod";
import { everyOf } from "../choices.js";
import type { Session } from "../session.js";
import { defineTool, READ, WRITE } from "../tool.js";
import { apiObject, configurationId, versionNumber, yamlText } from "./shapes.js";

type LintRequest = BodyOf<"lintOttl">;
type OttlContext = Extract<LintRequest, { context: unknown }>["context"];

/** The API's OTTL contexts, held to the OpenAPI document at compile time. */
const OTTL_CONTEXTS = everyOf<OttlContext>()(["log", "span", "spanevent", "metric", "datapoint", "resource", "scope"]);
const OTTL_KINDS = ["condition", "statement", "value"] as const;

/** A run waits this long by default before answering it still runs (to poll with get_test_run). */
export const DEFAULT_WAIT_SECONDS = 45;

export const YAML_OR_EXPRESSIONS_MESSAGE = "Give yaml, or context with expressions: one of the two.";
export const NEED_A_TARGET_MESSAGE = "Give yaml, configuration_id, or both (yaml for the text, configuration_id for the collector it's pinned to).";
export const VERSION_NEEDS_CONFIGURATION_MESSAGE = "version needs configuration_id.";
export const SAVED_RULES_NEED_VERSION_MESSAGE = 'rules "save" and "saved" need a stored version (configuration_id), not yaml.';
export const SAVE_NEEDS_VERSION_MESSAGE = 'rules "save" writes the rules to a version: pass version (get_configuration lists them).';
export const SAMPLE_TEXT_ONLY_MESSAGE = "give the sample as sample_text: the MCP server reads no files.";

const validationErrors = z.array(z.strictObject({ message: z.string(), componentPath: z.string().nullable() }));

/** A run's results named: an unnamed rule is `rule N`. */
function named(run: TestRun): TestRun {
  if (run.validationResults === null) return run;
  return { ...run, validationResults: run.validationResults.map((result) => (result.name === "" ? { ...result, name: `rule ${result.position}` } : result)) };
}

export function registerCheckTools(server: McpServer, session: Session): void {
  defineTool(
    server,
    session,
    {
      name: "validate_configuration",
      title: "Validate configuration",
      description:
        "Validate a YAML on a real collector, storing nothing; the organization's ${org:NAME} variables are filled in. With configuration_id, on the collector that configuration's latest version is pinned to (always pass it for a YAML that belongs to one); explicit collector_version and distribution win. An invalid YAML is a result (valid false, the collector's errors), not an error.",
      input: z.strictObject({
        yaml: yamlText,
        configuration_id: configurationId.optional(),
        collector_version: z.string().optional().describe("The collector's version, e.g. 0.147.0."),
        distribution: z.string().optional().describe("The collector's distribution, e.g. otelcol-contrib."),
      }),
      output: z.strictObject({
        valid: z.boolean(),
        collectorVersion: z.string(),
        errors: validationErrors,
        pinnedFrom: z.strictObject({ configurationId: z.string(), versionNumber }).optional(),
      }),
      annotations: READ,
    },
    async ({ yaml, configuration_id, collector_version, distribution }, client) => {
      let collectorVersion = collector_version;
      let chosenDistribution = distribution;
      let pinnedFrom: { configurationId: string; versionNumber: number } | undefined;
      if (configuration_id !== undefined) {
        const pin = await client.workflows.collectorOf({ configurationId: configuration_id });
        collectorVersion ??= pin.collectorVersion;
        chosenDistribution ??= pin.distribution;
        pinnedFrom = { configurationId: configuration_id, versionNumber: pin.versionNumber };
      }
      const verdict = await client.api.validation.validate({
        yaml,
        ...(chosenDistribution === undefined ? {} : { distribution: chosenDistribution }),
        ...(collectorVersion === undefined ? {} : { collectorVersion }),
      });
      return { ...verdict, ...(pinnedFrom === undefined ? {} : { pinnedFrom }) };
    },
  );

  defineTool(
    server,
    session,
    {
      name: "lint_ottl",
      title: "Lint OTTL",
      description:
        "Parse-check OTTL with the real grammar, storing nothing: every expression of a collector configuration's YAML (transform, filter, routing, tail_sampling), or expressions of a kind against a context. Run it after editing any of those blocks. A YAML that doesn't parse is a result (valid false, yamlErrors).",
      input: z.strictObject({
        yaml: yamlText.optional(),
        context: z.enum(OTTL_CONTEXTS).optional().describe("Lint expressions against this context."),
        kind: z.enum(OTTL_KINDS).optional().describe("What the expressions are; left out, conditions."),
        expressions: z.array(z.string()).optional().describe("The expressions, with context."),
      }),
      output: z.looseObject({ valid: z.boolean(), checked: z.number(), items: z.array(apiObject), skipped: z.array(z.string()), yamlErrors: validationErrors.optional() }),
      annotations: READ,
    },
    async ({ yaml, context, kind, expressions }, client) => {
      const byYaml = yaml !== undefined;
      const byExpressions = context !== undefined || expressions !== undefined;
      if (byYaml === byExpressions || (byExpressions && (context === undefined || expressions === undefined))) {
        throw new TelfloArgumentError(YAML_OR_EXPRESSIONS_MESSAGE);
      }
      const body: LintRequest =
        yaml !== undefined
          ? { yaml }
          : kind === "statement"
            ? { context: context!, statements: expressions! }
            : kind === "value"
              ? { context: context!, valueExpressions: expressions! }
              : { context: context!, conditions: expressions! };
      try {
        return await client.api.ottl.lint(body);
      } catch (error) {
        // A YAML that doesn't parse: a verdict on the text, with its errors, nothing linted.
        if (error instanceof TelfloApiError && error.status === 422 && error.code === "configuration_invalid") {
          const errors = (error.details as { errors?: Array<{ message: string; componentPath: string | null }> } | undefined)?.errors ?? [];
          return { valid: false, ottlVersion: null, checked: 0, items: [], skipped: [], yamlErrors: errors };
        }
        throw error;
      }
    },
  );

  defineTool(
    server,
    session,
    {
      name: "run_test",
      title: "Run test",
      description:
        "Run a test spec (the telflo CLI's YAML format: signal, pipeline, sample_text, rules of OTTL assertions) in the sandbox, on a YAML or a stored version (configuration_id, its version given, else the latest), then wait up to wait_seconds (default 45) for it to end. Rules: the spec's (inline, the default), the spec's saved to the version's Validation tab first (save, which needs version), or the version's saved ones (saved). A run still going answers ended false and its runId: poll get_test_run. A failed run, or failed rules, is a result, not an error.",
      input: z.strictObject({
        spec: z.string().describe("The test spec's YAML, its sample as sample_text."),
        yaml: yamlText.optional(),
        configuration_id: configurationId.optional(),
        version: versionNumber.optional().describe('With configuration_id: the version to run; left out, the latest. Required with rules "save".'),
        rules: z.enum(["inline", "save", "saved"]).optional(),
        collector_version: z.string().optional().describe("The collector's version, over the spec's and the pin's."),
        distribution: z.string().optional().describe("The collector's distribution, over the spec's and the pin's."),
        wait_seconds: z.number().int().min(1).max(600).optional(),
      }),
      output: z.strictObject({
        runId: z.string(),
        ended: z.boolean(),
        status: z.string().nullable(),
        run: apiObject.optional(),
        source: apiObject,
        collector: apiObject,
        rules: z.enum(["inline", "save", "saved"]),
        saved: apiObject.optional(),
        rulesIgnored: z.number(),
      }),
      annotations: WRITE,
    },
    async (args, client) => {
      const rules = args.rules ?? "inline";
      if (args.yaml === undefined && args.configuration_id === undefined) throw new TelfloArgumentError(NEED_A_TARGET_MESSAGE);
      if (args.version !== undefined && args.configuration_id === undefined) throw new TelfloArgumentError(VERSION_NEEDS_CONFIGURATION_MESSAGE);
      if (rules !== "inline" && (args.yaml !== undefined || args.configuration_id === undefined)) throw new TelfloArgumentError(SAVED_RULES_NEED_VERSION_MESSAGE);
      if (rules === "save" && args.version === undefined) throw new TelfloArgumentError(SAVE_NEEDS_VERSION_MESSAGE);
      let spec;
      try {
        spec = await parseTestSpec(args.spec, { readFile: () => Promise.reject(new Error("no files")), allowMissingRules: rules === "saved" });
      } catch (error) {
        if (error instanceof TestSpecError && error.field === "sample" && /can't read/.test(error.message)) throw new TestSpecError(SAMPLE_TEXT_ONLY_MESSAGE, "sample");
        throw error;
      }
      const collector = { collectorVersion: args.collector_version, distribution: args.distribution };
      const input: RunTestsInput =
        args.yaml === undefined
          ? { spec, collector, source: { configurationId: args.configuration_id!, version: args.version }, rules }
          : { spec, collector, source: args.configuration_id === undefined ? { yaml: args.yaml } : { yaml: args.yaml, configurationId: args.configuration_id, version: args.version } };
      // A rule the API refuses is named by its place in the spec, as the CLI names it.
      const started = await client.workflows.runTests(input).catch((error: unknown) => {
        throw specRuleRefusal(error) ?? error;
      });
      const { waitTimeoutMs: _wait, runId, ...choices } = started;
      try {
        const run = await client.workflows.waitForRun(runId, { timeoutMs: (args.wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000 });
        return { runId, ended: true, status: run.status, run: named(run), ...choices };
      } catch (error) {
        if (error instanceof RunTimedOut) return { runId, ended: false, status: error.lastStatus, ...choices };
        throw error;
      }
    },
  );

  defineTool(
    server,
    session,
    {
      name: "get_test_run",
      title: "Get test run",
      description: "A test run: its status (queued, running, succeeded, failed or validation_failed), its error, and each rule's result by name and place.",
      input: z.strictObject({ run_id: z.uuid().describe("The run's id (run_test's runId).") }),
      output: z.looseObject({ id: z.string(), status: z.string() }),
      annotations: READ,
    },
    async ({ run_id }, client) => named((await client.api.testRuns.get(run_id)) as ReplyOf<"getTestRun">),
  );
}
