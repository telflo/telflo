import { describe, expect, it } from "vitest";
import { buildLintBody, renderLint } from "./ottl.js";

/* OTTL lint's body and rendering. The contexts and kinds are held to the API's at compile time (everyOf); the limits are the API's. */

describe("buildLintBody", () => {
  it("sends every expression, however many and however long: the limits are the API's", () => {
    const expressions = [...Array.from({ length: 201 }, () => "true"), "x".repeat(10_000)];
    expect(buildLintBody(null, { context: "log", expr: expressions })).toEqual({ context: "log", conditions: expressions });
  });

  it("names statements and value expressions by --kind", () => {
    expect(buildLintBody(null, { context: "log", kind: "statement", expr: ["set(x, 1)"] })).toEqual({ context: "log", statements: ["set(x, 1)"] });
    expect(buildLintBody(null, { context: "log", kind: "value", expr: ["body"] })).toEqual({ context: "log", valueExpressions: ["body"] });
  });

  it("takes --kind condition by default", () => {
    expect(buildLintBody("a\n", { context: "span" })).toEqual({ context: "span", conditions: ["a"] });
  });
});

describe("renderLint", () => {
  it("strips control characters from every reply string", () => {
    const e = "\u001b]8;;x\u0007";
    const text = renderLint({
      valid: false,
      ottlVersion: `v1${e}`,
      checked: 1,
      items: [{ kind: "condition", index: 0, input: `i${e}`, valid: false, error: `err${e}`, context: "log", location: `loc${e}`, note: `n${e}` }],
      skipped: [`s${e}`],
    });
    expect(text).toBe(
      ["FAIL loc]8;;x", "      i]8;;x", "      error: err]8;;x", "      note:  n]8;;x", "skip  s]8;;x", "1 of 1 expressions invalid (OTTL v1]8;;x)."].join("\n"),
    );
  });

  it("leaves the version out when the evaluator wasn't asked", () => {
    expect(
      renderLint({
        valid: true,
        ottlVersion: null,
        checked: 1,
        items: [{ kind: "valueExpression", index: 0, input: "body", valid: true, error: null, context: "log", location: null, note: null }],
        skipped: [],
      }),
    ).toBe("ok   valueExpression[0]\n      body\nAll 1 expressions parse.");
  });
});
