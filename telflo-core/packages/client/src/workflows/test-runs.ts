import type { BodyOf, ReplyOf, TelfloApi } from "../api/telflo-api.js";
import { defaultSleep, type Sleep } from "../api/transport.js";
import type { TestSpec } from "../spec/test-spec.js";
import { collectorOf } from "./collector.js";
import { chooseVersion, type VersionChoice } from "./configurations.js";
import { TelfloArgumentError } from "../api/errors.js";
import { RunTimedOut } from "./errors.js";

/*
 * Test runs, the old CLI's `telflo test` without its printing (phase 6):
 * `runTests` saves the spec's rules when asked, then queues the run, and
 * answers once it's queued; `waitForRun` polls it until it ends. They stay
 * two because the MCP server offers them as two tools, and a model handles
 * a run's id better than one long call.
 *
 * - What runs (rows 6.5-6.9): a text, alone or on a configuration's pin
 *   (collectorOf); or a stored version, the one given or the latest.
 * - The collector (6.8): the caller's fields, then the pin, then the spec's,
 *   then the server's.
 * - The rules (6.10, 6.11): the spec's ("inline"); saved as the version's
 *   API-owned rules for the spec's pipeline, then run ("save"); or the
 *   version's saved rules as they are ("saved"). "save" writes, so it needs
 *   the version named (11.1): never the latest by default.
 * - Waiting (6.15-6.17): a poll at once, then every second for ten polls
 *   and every five after (inside the 60 requests a minute per token), until
 *   an ended status or the deadline (RunTimedOut). Time is injected.
 *
 * The text, the sample and the rules are configuration text: sent in the
 * body only, never in a message.
 */

/** A test run, as `GET /test-runs/{runId}` answers it: its results named. */
export type TestRun = ReplyOf<"getTestRun">;
export type TestRunStatus = TestRun["status"];
/** What `PUT …/validation-pipelines/{pipeline}` answers: the pipeline as it now is, and the counts. */
export type SavedRules = ReplyOf<"replaceValidationPipelineRules">;

/** A run's end: the last three statuses. */
export const ENDED_TEST_RUN_STATUSES: ReadonlySet<TestRunStatus> = new Set<TestRunStatus>(["succeeded", "failed", "validation_failed"]);
/** Polls at this interval this many times, then BACKOFF_MULTIPLIER times slower. */
export const POLL_INTERVAL_MS = 1_000;
export const BACKOFF_AFTER_POLLS = 10;
export const BACKOFF_MULTIPLIER = 5;
/** A run's seconds when the spec names none: the API's default (a test holds it to the OpenAPI document). */
export const DEFAULT_TEST_RUN_DURATION_SECONDS = 5;
/** How long past a run's own duration `waitTimeoutMs` allows. */
export const WAIT_MARGIN_SECONDS = 120;

/** A text to run: alone, or on a configuration's pin (its version given, else its latest). */
export type TextSource =
  | { yaml: string; configurationId?: undefined; version?: undefined }
  | { yaml: string; configurationId: string; version?: number | undefined };

/** A stored version to run: the one given, else the latest. */
export interface VersionSource {
  configurationId: string;
  version?: number | undefined;
  yaml?: undefined;
}

/** The rules a run checks: the spec's, the spec's saved first, or the version's saved ones. */
export type RulesChoice = "inline" | "save" | "saved";

/** The collector to run on; a field left out falls to the pin's, the spec's, then the server's. */
export interface CollectorChoice {
  collectorVersion?: string | undefined;
  distribution?: string | undefined;
}

export type RunTestsInput = { spec: TestSpec; collector?: CollectorChoice | undefined } & (
  | { source: TextSource; rules?: "inline" | undefined }
  | { source: VersionSource; rules?: RulesChoice | undefined }
);

/** What ran: a text, or a version and how it was chosen. */
export type RunSource = { kind: "yaml" } | { kind: "version"; configurationId: string; versionNumber: number; chosen: VersionChoice };

/** The collector fields sent (none: the server's), and the pin that filled them, when one was read. */
export interface RunCollector extends CollectorChoice {
  pinnedFrom?: { configurationId: string; versionNumber: number; chosen: VersionChoice };
}

export interface StartedRun {
  runId: string;
  source: RunSource;
  collector: RunCollector;
  rules: RulesChoice;
  /** "save"'s reply: the pipeline as it now is, and how many rules were replaced and kept. */
  saved?: SavedRules;
  /** With "saved", the spec's rules not sent; otherwise 0. */
  rulesIgnored: number;
  /** How long to wait for it: its duration and WAIT_MARGIN_SECONDS. */
  waitTimeoutMs: number;
}

/** Saved rules need a stored version: a caller's mistake, refused before any call. */
export const SAVED_RULES_NEED_VERSION_MESSAGE = "Saved rules need a configuration's version, not a text.";
/** A spec's rules saved to a version, nothing run: its pipeline's API-owned rules replaced, the version named. */
export interface SaveRulesInput {
  configurationId: string;
  version: number;
  spec: TestSpec;
}

/** Saving rules writes to a version, so the caller names it: refused before any call. */
export const SAVE_NEEDS_VERSION_NUMBER_MESSAGE = "Saving rules needs the version's number: name the version they are saved to.";

type SavedRulesSignal = BodyOf<"replaceValidationPipelineRules">["signal"];

/**
 * A spec's rules saved as the version's API-owned rules for the spec's
 * pipeline (one PUT, 12.3): rules written in the Validation tab are kept.
 * Nothing runs; `runTests` with "save" calls it, then runs them. The
 * version is required (11.1): a caller without a number is refused.
 */
export async function saveRules(api: Pick<TelfloApi, "validationPipelines">, input: SaveRulesInput): Promise<SavedRules> {
  if (input.version === undefined) throw new TelfloArgumentError(SAVE_NEEDS_VERSION_NUMBER_MESSAGE);
  return api.validationPipelines.replaceRules(input.configurationId, input.version, input.spec.pipeline, {
    signal: input.spec.signal as SavedRulesSignal,
    rules: input.spec.rules,
  });
}

/** The run's source and collector, read from the API where they need it (6.6-6.8). */
async function resolveTarget(api: Pick<TelfloApi, "configurations">, input: RunTestsInput): Promise<{ source: RunSource; collector: RunCollector }> {
  const { spec, source } = input;
  const collector: RunCollector = {};
  let collectorVersion = input.collector?.collectorVersion;
  let distribution = input.collector?.distribution;
  let runSource: RunSource;
  if (source.yaml !== undefined) {
    runSource = { kind: "yaml" };
    if (source.configurationId !== undefined) {
      const pin = await collectorOf(api, { configurationId: source.configurationId, version: source.version });
      collectorVersion ??= pin.collectorVersion;
      distribution ??= pin.distribution;
      collector.pinnedFrom = { configurationId: source.configurationId, versionNumber: pin.versionNumber, chosen: pin.chosen };
    }
  } else {
    const { versionNumber, chosen } = await chooseVersion(api, source.configurationId, source.version);
    runSource = { kind: "version", configurationId: source.configurationId, versionNumber, chosen };
  }
  collectorVersion ??= spec.collectorVersion;
  distribution ??= spec.distribution;
  if (collectorVersion !== undefined) collector.collectorVersion = collectorVersion;
  if (distribution !== undefined) collector.distribution = distribution;
  return { source: runSource, collector };
}

/** `POST /test-runs`'s body (6.12): the spec's run, its rules or the saved ones, the collector, the text or the version. */
function queueBody(
  spec: TestSpec,
  yaml: string | undefined,
  source: RunSource,
  collector: CollectorChoice,
  useSavedRules: boolean,
): BodyOf<"queueTestRun"> {
  return {
    sample: spec.sample,
    signal: spec.signal,
    pipeline: spec.pipeline,
    ...(spec.durationSeconds !== undefined && { durationSeconds: spec.durationSeconds }),
    ...(useSavedRules ? { useSavedRules: true } : { rules: spec.rules }),
    ...(collector.collectorVersion !== undefined && { collectorVersion: collector.collectorVersion }),
    ...(collector.distribution !== undefined && { distribution: collector.distribution }),
    ...(source.kind === "version" ? { configurationId: source.configurationId, versionNumber: source.versionNumber } : { yaml }),
    // The generated source and rules unions can't follow spreads.
  } as BodyOf<"queueTestRun">;
}

/**
 * A spec's run, queued: what runs and on which collector, its rules saved
 * first with "save". It answers once the run is queued (the API's 202);
 * `waitForRun` waits. The API's refusals pass through (6.19).
 */
export async function runTests(
  api: Pick<TelfloApi, "configurations" | "validationPipelines" | "testRuns">,
  input: RunTestsInput,
): Promise<StartedRun> {
  const rules: RulesChoice = input.rules ?? "inline";
  if (rules !== "inline" && input.source.yaml !== undefined) throw new TypeError(SAVED_RULES_NEED_VERSION_MESSAGE);
  if (rules === "save" && input.source.version === undefined) throw new TelfloArgumentError(SAVE_NEEDS_VERSION_NUMBER_MESSAGE);
  const { spec } = input;
  const { source, collector } = await resolveTarget(api, input);
  let saved: SavedRules | undefined;
  if (rules === "save" && source.kind === "version") {
    saved = await saveRules(api, { configurationId: source.configurationId, version: source.versionNumber, spec });
  }
  const queued = await api.testRuns.queue(queueBody(spec, input.source.yaml, source, collector, rules !== "inline"));
  return {
    runId: queued.id,
    source,
    collector,
    rules,
    ...(saved !== undefined && { saved }),
    rulesIgnored: rules === "saved" ? spec.rules.length : 0,
    waitTimeoutMs: ((spec.durationSeconds ?? DEFAULT_TEST_RUN_DURATION_SECONDS) + WAIT_MARGIN_SECONDS) * 1000,
  };
}

export interface WaitForRunOptions {
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

/** The waiting's clock: its sleep (a test's, never waiting) and its now. */
export interface WaitClock {
  sleep?: Sleep | undefined;
  now?: (() => number) | undefined;
}

/**
 * The run once it has ended, whatever its status: a failed run is an
 * answer (6.18). The first poll is at once; the first BACKOFF_AFTER_POLLS
 * are POLL_INTERVAL_MS apart, the rest BACKOFF_MULTIPLIER times that.
 * Not ended by the deadline: RunTimedOut. An aborted signal ends the wait
 * with its reason; a 429 while polling is the transport's to retry.
 */
export async function waitForRun(api: Pick<TelfloApi, "testRuns">, clock: WaitClock, runId: string, options: WaitForRunOptions): Promise<TestRun> {
  const sleep = clock.sleep ?? defaultSleep;
  const now = clock.now ?? Date.now;
  const { timeoutMs, signal } = options;
  const deadline = now() + timeoutMs;
  let lastStatus: TestRunStatus | null = null;
  for (let polls = 0; now() < deadline; ) {
    signal?.throwIfAborted();
    const run = await api.testRuns.get(runId);
    polls += 1;
    lastStatus = run.status;
    if (ENDED_TEST_RUN_STATUSES.has(run.status)) return run;
    await sleep(polls <= BACKOFF_AFTER_POLLS ? POLL_INTERVAL_MS : POLL_INTERVAL_MS * BACKOFF_MULTIPLIER, signal);
  }
  throw new RunTimedOut(runId, timeoutMs, lastStatus);
}
