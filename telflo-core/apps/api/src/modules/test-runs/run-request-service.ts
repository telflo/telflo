import { Readable } from "node:stream";
import {
  PUBLIC_TEST_RUN_PIPELINE_NOT_IN_CONFIGURATION_MESSAGE,
  PUBLIC_TEST_RUN_SAMPLE_FILE_NAME,
  PUBLIC_TEST_RUN_SAMPLE_MAXIMUM_BYTES,
  PUBLIC_TEST_RUN_TEXT_NOT_RUNNABLE_MESSAGE,
  TestRunYamlSchema,
  type PublicQueueTestRunRequestSchema,
  type ValidationRuleSnapshot,
} from "@telflo/contracts";
import type { z } from "zod";
import type { RateLimiters } from "../../http/rate-limits.js";
import type { IConfigurationService } from "../configurations/service.js";
import { hasPipelineKey } from "../configurations/yaml-pipelines.js";
import type { Actor } from "../organizations/service.js";
import type { IValidationRuleCheck } from "../validation-pipelines/service.js";
import { testRunDistributionMismatch, testRunRateLimited, testRunSampleTooLarge, testRunTextInvalid } from "./errors.js";
import { checkedInlineRules } from "./inline-rules.js";
import type { ITestFileService } from "./test-file-service.js";
import type { ITestRunService } from "./test-run-service.js";

/*
 * A test run queued from one request: its text (given, or a version's by
 * number), its sample (given as text), and its rules (given, or the
 * version's saved ones). The public `POST /test-runs` is a thin route over
 * it; the browser's runs queue from a stored file and a version id instead
 * (test-run-service.ts).
 *
 * In this order:
 *   1. the sample's size once decoded, UTF-8, at most 1 MiB, 413
 *      `payload_too_large` (the route's body limit is 8 MiB: JSON's escapes
 *      can grow a 1 MiB sample six times);
 *   2. a version's run: its id by number (`versionIdOf`, the configurations'
 *      404s), its text and pin (`getVersion`), a `distribution` that isn't
 *      its configuration's 400, a text a run can't take 422;
 *   3. the pipeline a key of the text's `service.pipelines`
 *      (configurations/yaml-pipelines.ts), 422 `configuration_invalid` in
 *      fixed words;
 *   4. the cheap refusals (`precheckQueue`), before anything is stored or
 *      spent: `useSavedRules` with no saved rules 422, the pin's 400s, the
 *      person's waiting runs full 429 `test_run_queue_full`, the tester or
 *      the evaluator known down 503;
 *   5. the run's minute (`testRunsPerUser`, 429 `test_run_rate_limited`),
 *      admitted here, before a rule check or an upload is spent, and handed
 *      to the queue, which doesn't admit again. Any refusal before the
 *      run's input is copied gives it back: steps 6 and 7's here, the
 *      queue's own until its copy begins;
 *   6. inline rules checked (inline-rules.ts: `checkNewRules`), before
 *      anything is stored;
 *   7. the sample stored as the caller's test file `api-sample.json`,
 *      counted in `testFileUploadsPerUser` first;
 *   8. the run queued from it (a version's run through `queue`, its rules
 *      the request's, or the database's with `useSavedRules`; a YAML run
 *      through `queueFromYaml`), which checks step 4's again. Any refusal
 *      there removes the sample it stored, which nothing else references;
 *      once queued, the sample is removed too unless the caller keeps it
 *      (`keepSample`: a person's stays in their My Files; a service
 *      account's is reachable by no one once the run holds its own copy).
 *
 * The text, the sample and the rules are configuration text: never a log
 * line, an error's message, an audit row or a URL. Its log lines name ids.
 */

/** A queue request as the contract parses it. */
export type RunRequest = z.output<typeof PublicQueueTestRunRequestSchema>;

export interface RunRequestServiceDependencies {
  configurations: Pick<IConfigurationService, "versionIdOf" | "getVersion">;
  runs: Pick<ITestRunService, "precheckQueue" | "queue" | "queueFromYaml">;
  files: Pick<ITestFileService, "prepareSave" | "save" | "remove">;
  /** The Validation tab's check: the shared instance. */
  ruleCheck: IValidationRuleCheck;
  rateLimiters: Pick<RateLimiters, "testRunsPerUser" | "testFileUploadsPerUser">;
  log: { warn(details: Record<string, unknown>, message: string): void };
}

export interface IRunRequestService {
  /** Queues the request's run, as above, and answers its id. */
  queue(actor: Actor, organizationId: string, request: RunRequest, options: { keepSample: boolean }): Promise<{ id: string }>;
}

export function createRunRequestService(deps: RunRequestServiceDependencies): IRunRequestService {
  const { configurations, runs, files, ruleCheck, rateLimiters, log } = deps;

  return {
    async queue(actor, organizationId, request, { keepSample }) {
      const { userId } = actor.context;
      // 1. The sample's size, decoded.
      if (Buffer.byteLength(request.sample, "utf8") > PUBLIC_TEST_RUN_SAMPLE_MAXIMUM_BYTES) throw testRunSampleTooLarge();

      // 2. The text: the request's, or the version's.
      let source:
        | { kind: "yaml"; yaml: string }
        | { kind: "version"; configurationId: string; versionId: string; yaml: string; distribution: string; collectorVersion: string };
      if (request.yaml !== undefined) {
        source = { kind: "yaml", yaml: request.yaml };
      } else {
        // The contract requires both with no `yaml`.
        const configurationId = request.configurationId!;
        const versionId = await configurations.versionIdOf(actor, organizationId, configurationId, request.versionNumber!);
        const { configuration, version } = await configurations.getVersion(actor, organizationId, configurationId, versionId);
        if (request.distribution !== undefined && request.distribution !== configuration.collectorDistribution) {
          throw testRunDistributionMismatch();
        }
        if (!TestRunYamlSchema.safeParse(version.yamlContent).success) {
          throw testRunTextInvalid(PUBLIC_TEST_RUN_TEXT_NOT_RUNNABLE_MESSAGE, null);
        }
        source = {
          kind: "version",
          configurationId: configuration.id,
          versionId,
          yaml: version.yamlContent,
          distribution: configuration.collectorDistribution,
          collectorVersion: request.collectorVersion ?? version.collectorVersion,
        };
      }

      // 3. The pipeline is the text's.
      if (!hasPipelineKey(source.yaml, request.pipeline)) {
        throw testRunTextInvalid(PUBLIC_TEST_RUN_PIPELINE_NOT_IN_CONFIGURATION_MESSAGE, "service.pipelines");
      }

      // 4. The cheap refusals, before a sample is stored or a check spent,
      // each checked again when the run is queued: saved rules to run, the
      // pin, the tester's and (a run with rules always has some) the
      // evaluator's down states.
      await runs.precheckQueue(actor, organizationId, {
        pin:
          source.kind === "version"
            ? { distribution: source.distribution, collectorVersion: source.collectorVersion }
            : { distribution: request.distribution, collectorVersion: request.collectorVersion },
        ...(request.useSavedRules && source.kind === "version"
          ? {
              savedRulesOf: {
                configurationId: source.configurationId,
                versionId: source.versionId,
                pipeline: request.pipeline,
                signal: request.signal,
              },
            }
          : {}),
        hasRules: true,
      });

      // 5. The run's minute, before a check or an upload is spent; the queue
      // takes it and admits no other.
      const admission = rateLimiters.testRunsPerUser.admit(userId, organizationId);
      if (!admission.isAdmitted) throw testRunRateLimited(admission.retryAfterSeconds);

      let inlineRules: ValidationRuleSnapshot[] | undefined;
      let sample: Awaited<ReturnType<typeof files.save>>;
      try {
        // 6. Inline rules, checked before anything is stored; useSavedRules the database's.
        const ids =
          source.kind === "version"
            ? { organizationId, configurationId: source.configurationId, versionId: source.versionId }
            : { organizationId };
        // The contract requires `rules` without `useSavedRules`.
        inlineRules =
          request.rules === undefined ? undefined : await checkedInlineRules(ruleCheck, actor, request.signal, request.rules, ids);

        // 7. The sample, as the caller's test file.
        rateLimiters.testFileUploadsPerUser(userId, organizationId);
        const { fileId } = await files.prepareSave(actor, organizationId);
        sample = await files.save(actor, organizationId, {
          fileId,
          displayName: PUBLIC_TEST_RUN_SAMPLE_FILE_NAME,
          description: "",
          fileName: PUBLIC_TEST_RUN_SAMPLE_FILE_NAME,
          content: Readable.from([Buffer.from(request.sample, "utf8")]),
          maxBytes: PUBLIC_TEST_RUN_SAMPLE_MAXIMUM_BYTES,
          finish: () => Promise.resolve(),
        });
      } catch (error) {
        // Nothing copied yet: the minute goes back.
        admission.refund();
        throw error;
      }

      // 8. The run, its input copied from the sample as any input is; the
      // queue owns the minute from here (refunded until its copy begins).
      let runId: string;
      try {
        if (source.kind === "version") {
          const queued = await runs.queue(
            actor,
            organizationId,
            source.configurationId,
            source.versionId,
            {
              inputFileId: sample.id,
              pipeline: request.pipeline,
              signal: request.signal,
              durationSeconds: request.durationSeconds,
              yaml: source.yaml,
              collectorVersion: source.collectorVersion,
            },
            inlineRules === undefined ? { requireSavedRules: true, admission } : { inlineRules, admission },
          );
          runId = queued.run.id;
        } else {
          const queued = await runs.queueFromYaml(actor, organizationId, {
            yaml: source.yaml,
            distribution: request.distribution,
            collectorVersion: request.collectorVersion,
            inputFileId: sample.id,
            pipeline: request.pipeline,
            signal: request.signal,
            durationSeconds: request.durationSeconds,
            // A YAML run can't use saved rules (the contract), so it has inline ones.
            inlineRules: inlineRules ?? [],
            admission,
          });
          runId = queued.id;
        }
      } catch (error) {
        // Nothing queued: the sample this request stored goes.
        try {
          await files.remove(actor, organizationId, sample.id);
        } catch {
          log.warn({ organizationId }, "a refused test run's sample could not be removed");
        }
        throw error;
      }
      // The run holds its own copy: the sample stays only when the caller keeps it.
      if (!keepSample) {
        try {
          await files.remove(actor, organizationId, sample.id);
        } catch {
          log.warn({ organizationId }, "a queued test run's sample could not be removed");
        }
      }
      return { id: runId };
    },
  };
}
