/*
 * `telflo test`'s usage checks and its waiting's clock; the calls are the
 * client's (`workflows.runTests`, `workflows.waitForRun`,
 * `api.testRuns.output`). The clock is settable so a test's never waits:
 * the client polls and backs off on it.
 */

import { EXIT, ExitError } from "../output.js";

/** The clock a run's polling and a 429's waits use. */
export interface TestRunClock {
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
}

const REAL_CLOCK: TestRunClock = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

let clock: TestRunClock = REAL_CLOCK;

export function testRunClock(): TestRunClock {
  return clock;
}

/** Tests only: a fake clock (its sleep advancing its now); none restores the real one. */
export function setTestRunClock(next?: Partial<TestRunClock>): void {
  clock = { ...REAL_CLOCK, ...next };
}

export const NEED_A_TARGET_MESSAGE = "Give -f <file>, --config <id>, or both (-f for the YAML, --config for the collector it's pinned to).";
export const VERSION_NEEDS_CONFIG_MESSAGE = "--version needs --config <id>.";

/** What to test: a text, a stored version, or a text on a stored version's pin; a usage error (exit 2) otherwise. */
export function assertTestTargetUsage(input: { hasYaml: boolean; configurationId?: string | undefined; version?: number | undefined }): void {
  if (!input.hasYaml && input.configurationId === undefined) throw new ExitError(NEED_A_TARGET_MESSAGE, EXIT.USAGE);
  if (input.version !== undefined && input.configurationId === undefined) throw new ExitError(VERSION_NEEDS_CONFIG_MESSAGE, EXIT.USAGE);
}
