import { describe, expect, it } from "vitest";
import { PublicTestRunSchema } from "@telflo/contracts";
import type { AnyTestRun } from "./repositories/test-run-repository.js";
import { namedResults, toRunView } from "./run-view.js";

// The public reply's run: its results named from the run's own copy of its
// rules (rows 6.1-6.3).

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";

const result = (id: string, passed = true) => ({ id, passed, error: null, advisory: null, detail: null });
const rule = (id: string, position: number, name: string) => ({ id, position, kind: "contains_text", target: "output", pattern: "x", ottl: null, name, description: "" });

describe("namedResults", () => {
  it("[6.1] names each result from the copy by id, placed from 1 in the run's order whatever the stored positions", () => {
    expect(namedResults([rule(R1, 3, "first"), rule(R2, 7, "second")], [result(R1), result(R2, false)])).toEqual([
      { ...result(R1), name: "first", position: 1 },
      { ...result(R2, false), name: "second", position: 2 },
    ]);
  });

  it('[6.2] an unnamed rule, or one the copy lacks, is named ""', () => {
    expect(namedResults([rule(R1, 1, "")], [result(R1), result(R2)])).toEqual([
      { ...result(R1), name: "", position: 1 },
      { ...result(R2), name: "", position: 2 },
    ]);
  });

  it("results not checked stay null", () => {
    expect(namedResults([rule(R1, 1, "first")], null)).toBeNull();
  });
});

describe("toRunView", () => {
  it("[6.1] answers the public run, its results named, as its schema has it", () => {
    const run = {
      id: "33333333-3333-4333-8333-333333333333",
      status: "validation_failed",
      signal: "logs",
      pipeline: "logs/app",
      timings: { totalMs: 812 },
      collectorVersion: "0.120.0",
      collectorDistribution: "otelcol-contrib",
      validationRules: [rule(R1, 1, "first")],
      validationResults: [{ ...result(R1, false), detail: { kind: "no_match", source: "output", searchedCharacters: 10 } }],
      mutations: [],
      compatibility: [],
      errorMessage: null,
      queuedAt: new Date("2026-12-05T00:00:00.000Z"),
    } as unknown as AnyTestRun;
    const view = toRunView(run);
    expect(PublicTestRunSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({ success: false, durationMs: 812, distribution: "otelcol-contrib", validationResults: [{ id: R1, name: "first", position: 1, passed: false }] });
  });
});
