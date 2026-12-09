/*
 * `telflo config rules show|save`, added to the `config` command
 * `program.ts` creates: a version's saved validation rules, what `telflo
 * test --saved` runs and the Validation tab shows.
 *
 * - `show <id> [--version <n>]` (the client's rulesOf): the version's
 *   validation pipelines, default the latest.
 * - `save <id> --version <n> --spec <file|->` (the client's saveRules): the
 *   spec's rules saved as the named version's API-owned rules for the
 *   spec's pipeline, with nothing run (`telflo test --save` saves, then
 *   runs). `--version` is required: it writes. The spec needs no sample.
 *   A rule the server refuses is named by its place, as `test` names it.
 *
 * Rules' names and texts are configuration text: printed for the person who
 * asked, each server string one line without control characters (`cell`),
 * never in a message.
 */

import type { Command } from "commander";
import { parseTestSpec, type ValidationPipeline } from "@telflo/client";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import { readInput } from "../input.js";
import { emit, printTable, terminalText } from "../output.js";
import { cell, namingRefusals, positiveInteger, SAVED_LINE, savedSummary } from "./test.js";

export const NO_PIPELINES_MESSAGE = (versionNumber: number): string => `No saved validation pipelines on version ${versionNumber}.`;

/** What a rule checks, in one line: an OTTL rule's context, quantifier, texts and count; another's pattern. */
export function describeRule(rule: Pick<ValidationPipeline["rules"][number], "kind" | "pattern" | "ottl">): string {
  if (rule.ottl === null) return cell(rule.pattern);
  const { context, quantifier, condition, expression, count } = rule.ottl;
  const parts: string[] = [context, quantifier];
  if (expression !== undefined) parts.push(expression);
  if (condition !== undefined) parts.push(quantifier === "distinct" ? `where ${condition}` : condition);
  if (count !== undefined) parts.push(`${count.operator} ${count.value}${count.value2 === undefined ? "" : `..${count.value2}`}`);
  return cell(parts.join(" "));
}

function renderPipeline(pipeline: ValidationPipeline): string {
  const owned = pipeline.rules.filter((rule) => rule.isApiOwned).length;
  return [
    `${cell(pipeline.pipeline)} (${cell(pipeline.signal)}): ${pipeline.rules.length} rules, ${owned} API-owned`,
    printTable(
      pipeline.rules.map((rule, index) => ({
        "#": index + 1,
        name: cell(rule.name),
        kind: cell(rule.kind),
        target: cell(rule.target),
        api: rule.isApiOwned ? "yes" : "",
        rule: describeRule(rule),
      })),
      ["#", "name", "kind", "target", "api", "rule"],
    ),
  ].join("\n");
}

export interface SaveRulesOptions {
  spec: string;
  version: number;
}

/** `telflo config rules save`: the spec's rules saved to the named version, nothing run. */
export async function saveConfigRules(id: string, options: SaveRulesOptions, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // The usage checks (a malformed id, a spec that can't be read or parsed) are exit 2 before the login is read.
  const configurationId = requireId(id, "configuration");
  const spec = await parseTestSpec(await readInput(options.spec), {
    readFile: () => Promise.reject(new Error("no sample is read")),
    withoutSample: true,
  });
  const saved = await namingRefusals(() => requireClient(env).workflows.saveRules({ configurationId, version: options.version, spec }));
  emit({ configurationId, versionNumber: options.version, savedPipeline: savedSummary(saved) }, () =>
    terminalText(SAVED_LINE(spec.rules.length, spec.pipeline, options.version, saved)),
  );
}

/** `telflo config rules show`. */
export async function showConfigRules(id: string, options: { version?: number }, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const configurationId = requireId(id, "configuration");
  const { versionNumber, items } = await requireClient(env).workflows.rulesOf({ configurationId, version: options.version });
  emit({ configurationId, versionNumber, items }, () =>
    items.length === 0 ? NO_PIPELINES_MESSAGE(versionNumber) : items.map(renderPipeline).join("\n\n"),
  );
}

export function registerConfigRulesCommand(config: Command): void {
  const rules = config.command("rules").description("Show or save the validation rules saved on a version (the Validation tab's)");

  rules
    .command("show")
    .description("Show the validation rules saved on a version (what telflo test --saved runs)")
    .argument("<id>", "the configuration's id")
    .option("--version <n>", "the version (default the latest)", positiveInteger("--version"))
    .action((id: string, options: { version?: number }) => showConfigRules(id, options));

  rules
    .command("save")
    .description("Save a test spec's rules as a version's validation rules for its pipeline, running nothing (telflo test --save saves and runs)")
    .argument("<id>", "the configuration's id")
    .requiredOption("--version <n>", "the version the rules are saved to", positiveInteger("--version"))
    .requiredOption("--spec <file>", "the test spec's YAML file, or - for stdin (its sample isn't needed)")
    .action((id: string, options: SaveRulesOptions) => saveConfigRules(id, options));
}
