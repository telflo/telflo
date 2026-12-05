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
  sleep?: Sleep | undefined;
}

/** The shared workflows, so far: the configurations' (configurations.ts) and the collector's (collector.ts). */
export interface Workflows {
  /** The collector a version is pinned to: the one given, or the latest. */
  collectorOf(input: CollectorOfInput): Promise<CollectorPin>;
  /** A version with its YAML: the one given, or the latest. */
  pullVersion(input: PullVersionInput): Promise<PulledVersion>;
  /** A text saved as a draft's new text or as the next version, validated, and published if asked. */
  pushVersion(input: PushVersionInput): Promise<PushVersionResult>;
  /** A version's validation pipelines and their rules: the one given, or the latest. */
  rulesOf(input: RulesOfInput): Promise<VersionRules>;
}

/** The workflows over `api`. */
export function createWorkflows(deps: WorkflowDependencies): Workflows {
  const { api } = deps;
  return {
    collectorOf: (input) => collectorOf(api, input),
    pullVersion: (input) => pullVersion(api, input),
    pushVersion: (input) => pushVersion(api, input),
    rulesOf: (input) => rulesOf(api, input),
  };
}
