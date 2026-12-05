import type { PublicTestRun, PublicValidationRuleResult } from "@telflo/contracts";
import type { AnyTestRun } from "./repositories/test-run-repository.js";

/*
 * A run as the public surface answers it (`GET /test-runs/{runId}`), from the
 * stored run, one for one, its rules' results named (phase 6, rows 6.1-6.3).
 * The names come from the run's own copy of its rules, taken when it was
 * queued, joined by id: a rule renamed since keeps the name it ran under.
 * The web's reply carries that copy whole and joins it itself, since it
 * shows each rule in full.
 */

/** Ended: succeeded, failed or validation_failed. */
const isEnded = (status: AnyTestRun["status"]) => status !== "queued" && status !== "running";

/** A snapshot rule's id and name, read defensively: the snapshot is stored JSON. */
function namesById(rules: readonly unknown[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const rule of rules) {
    const { id, name } = (rule ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id === "string") names.set(id, typeof name === "string" ? name : "");
  }
  return names;
}

/**
 * Each result with its rule's name (`""` for an unnamed rule, or one the
 * copy lacks) and its place in the run, from 1: the results are one per
 * rule, in the rules' order. Null stays null (not checked, or no rules).
 */
export function namedResults(rules: readonly unknown[], results: readonly unknown[] | null): PublicValidationRuleResult[] | null {
  if (results === null) return null;
  const names = namesById(rules);
  return results.map((result, index) => {
    // As the dispatcher stored it, within the contract's bounds; the reply's schema checks it.
    const stored = result as Omit<PublicValidationRuleResult, "name" | "position">;
    return { ...stored, name: names.get(stored.id) ?? "", position: index + 1 };
  });
}

/** The public reply's run. */
export function toRunView(run: AnyTestRun): PublicTestRun {
  const totalMs = run.timings?.totalMs;
  return {
    id: run.id,
    status: run.status,
    success: isEnded(run.status) ? run.status === "succeeded" : null,
    signal: run.signal,
    pipeline: run.pipeline,
    durationMs: typeof totalMs === "number" ? totalMs : null,
    collectorVersion: run.collectorVersion,
    distribution: run.collectorDistribution,
    validationResults: namedResults(run.validationRules, run.validationResults),
    // As the dispatcher stored them, within the contract's bounds; the reply's schema checks them.
    mutations: run.mutations as PublicTestRun["mutations"],
    compatibility: run.compatibility as PublicTestRun["compatibility"],
    errorMessage: run.errorMessage,
    createdAt: run.queuedAt.toISOString(),
  };
}
