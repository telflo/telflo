import { describe, expect, it } from "vitest";
import { EXIT, type ExitError } from "../output.js";
import { assertTestTargetUsage, NEED_A_TARGET_MESSAGE, setTestRunClock, testRunClock, VERSION_NEEDS_CONFIG_MESSAGE } from "./test-runs.js";

/* telflo test's usage checks and its clock; the run's calls, polling and backoff are the client's (its runTests and waitForRun tests). */

const CONFIGURATION = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

describe("assertTestTargetUsage", () => {
  const usage = (input: Parameters<typeof assertTestTargetUsage>[0]): string => {
    try {
      assertTestTargetUsage(input);
    } catch (error) {
      expect((error as ExitError).exitCode).toBe(EXIT.USAGE);
      return (error as ExitError).message;
    }
    return "";
  };

  it("needs a text or a configuration, and a version only with a configuration", () => {
    expect(usage({ hasYaml: false })).toBe(NEED_A_TARGET_MESSAGE);
    expect(usage({ hasYaml: false, version: 3 })).toBe(NEED_A_TARGET_MESSAGE);
    expect(usage({ hasYaml: true, version: 3 })).toBe(VERSION_NEEDS_CONFIG_MESSAGE);
    expect(usage({ hasYaml: true })).toBe("");
    expect(usage({ hasYaml: false, configurationId: CONFIGURATION })).toBe("");
    expect(usage({ hasYaml: true, configurationId: CONFIGURATION, version: 2 })).toBe("");
  });
});

describe("the clock", () => {
  it("is a test's after setTestRunClock(next), and the real one is back after setTestRunClock()", async () => {
    setTestRunClock({ now: () => 42 });
    expect(testRunClock().now()).toBe(42);
    setTestRunClock();
    const clock = testRunClock();
    const before = Date.now();
    expect(Math.abs(clock.now() - before)).toBeLessThan(60_000);
    await clock.sleep(0);
  });
});
