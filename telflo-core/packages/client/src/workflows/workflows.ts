import type { TelfloApi } from "../api/telflo-api.js";
import type { Sleep } from "../api/transport.js";
import {
  pullVersion,
  pushVersion,
  rulesOf,
  type PulledVersion,
  type PullVersionInput,
  type PushVersionInput,
  type PushVersionResult,
  type RulesOfInput,
  type VersionRules,
} from "./configurations.js";
import { collectorOf, type CollectorOfInput, type CollectorPin } from "./collector.js";
import {
  assignVersion,
  createGroup,
  type AssignedVersion,
  type AssignVersionInput,
  type CreatedGroup,
  type CreateGroupInput,
} from "./fleets.js";
import {
  runTests,
  saveRules,
  waitForRun,
  type RunTestsInput,
  type SavedRules,
  type SaveRulesInput,
  type StartedRun,
  type TestRun,
  type WaitForRunOptions,
} from "./test-runs.js";

/*
 * The workflows the Telflo CLI and MCP server share: a client's choices
 * (which version or collector, several calls in order, how to wait) made
 * with ordinary calls to public operations through TelfloApi. Each takes
 * no input or output but those calls: no console, file system, environment
 * or exit code. Every choice it makes is in its result; its errors are
 * typed; its waiting takes the injected `sleep` and an AbortSignal, so a
 * test never waits.
 *
 * Each workflow lands with the phase of the API work that needs it:
 * pushing and pulling versions with the configurations' (phase 3), the
 * collector of a version with validation's (4), a group's version with the
 * fleets' (5), and running and waiting for tests with the test runs' (6).
 */

export interface WorkflowDependencies {
  /** Only the operations a workflow calls are used: a test's mock may hold just those. */
  api: TelfloApi;
  /** How waiting sleeps (the transport's default when left out): a test's never waits. */
  sleep?: Sleep | undefined;
  /** The clock a wait's deadline is read on (Date.now when left out). */
  now?: (() => number) | undefined;
}

/** The shared workflows: the configurations' (configurations.ts), the collector's (collector.ts), the fleets' (fleets.ts) and the test runs' (test-runs.ts). */
export interface Workflows {
  /** A group of a fleet assigned a configuration's version: the group named or picked, the version given or the highest published. */
  assignVersion(input: AssignVersionInput): Promise<AssignedVersion>;
  /** A new group of a fleet, serving a configuration's version: the one given, or the highest published. */
  createGroup(input: CreateGroupInput): Promise<CreatedGroup>;
  /** The collector a version is pinned to: the one given, or the latest. */
  collectorOf(input: CollectorOfInput): Promise<CollectorPin>;
  /** A version with its YAML: the one given, or the latest. */
  pullVersion(input: PullVersionInput): Promise<PulledVersion>;
  /** A text saved as a draft's new text or as the next version, validated, and published if asked. */
  pushVersion(input: PushVersionInput): Promise<PushVersionResult>;
  /** A version's validation pipelines and their rules: the one given, or the latest. */
  rulesOf(input: RulesOfInput): Promise<VersionRules>;
  /** A spec's rules saved as a named version's API-owned rules for its pipeline; nothing runs. */
  saveRules(input: SaveRulesInput): Promise<SavedRules>;
  /** A spec's run queued: a text or a stored version, its rules the spec's, saved first, or the version's saved ones. */
  runTests(input: RunTestsInput): Promise<StartedRun>;
  /** A run once it has ended (RunTimedOut past the deadline). */
  waitForRun(runId: string, options: WaitForRunOptions): Promise<TestRun>;
}

/** The workflows over `api`. */
export function createWorkflows(deps: WorkflowDependencies): Workflows {
  const { api } = deps;
  return {
    assignVersion: (input) => assignVersion(api, input),
    createGroup: (input) => createGroup(api, input),
    collectorOf: (input) => collectorOf(api, input),
    pullVersion: (input) => pullVersion(api, input),
    pushVersion: (input) => pushVersion(api, input),
    rulesOf: (input) => rulesOf(api, input),
    runTests: (input) => runTests(api, input),
    saveRules: (input) => saveRules(api, input),
    waitForRun: (runId, options) => waitForRun(api, { sleep: deps.sleep, now: deps.now }, runId, options),
  };
}
