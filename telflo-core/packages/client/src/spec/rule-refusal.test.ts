import { describe, expect, it } from "vitest";
import { TelfloApiError } from "../api/errors.js";
import { specRuleRefusal } from "./rule-refusal.js";
import { TestSpecError } from "./test-spec.js";

// [6.20] The API's refusal of a spec's rule, named as the spec names it (the
// old CLI's ruleRefusalOf tests, ported).

describe("specRuleRefusal [6.20]", () => {
  it("validation_rule_invalid: the rule's place and the spec's fields its problems name", () => {
    const refusal = new TelfloApiError(400, "validation_rule_invalid", "m", {
      ruleIndex: 1,
      problems: [{ field: "pattern" }, { field: 3 }, null, { field: "ottl.count.value" }],
    });
    const named = specRuleRefusal(refusal);
    expect(named).toBeInstanceOf(TestSpecError);
    expect(named).toMatchObject({ field: "rules[1]", cause: refusal });
    expect(named?.message).toBe("test spec: rules[1] isn't a valid rule (count.value): the server's rule check refused it.");
    expect(specRuleRefusal(new TelfloApiError(400, "validation_rule_invalid", "m", { ruleIndex: 0 }))?.message).toBe(
      "test spec: rules[0] isn't a valid rule: the server's rule check refused it.",
    );
  });

  it("invalid_request at rules.N: its place, and the field when the spec has one", () => {
    expect(specRuleRefusal(new TelfloApiError(400, "invalid_request", "m", [{ path: ["rules", 0, "ottl", "count", "value2"] }]))).toMatchObject({
      field: "rules[0].count.value2",
      message: "test spec: the server refused rules[0].count.value2.",
    });
    // A path below the rule the spec has no field for names the rule alone.
    expect(specRuleRefusal(new TelfloApiError(400, "invalid_request", "m", [{ path: ["rules", 2, "kind"] }]))?.message).toBe(
      "test spec: the server refused rules[2].",
    );
  });

  it("leaves every other error alone, a 401 or 403 included", () => {
    expect(specRuleRefusal(new Error("x"))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(422, "validation_rule_invalid", "m", { ruleIndex: 0 }))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(400, "validation_rule_invalid", "m", { ruleIndex: "0" }))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(400, "validation_rule_invalid", "m"))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(400, "invalid_request", "m", [{ path: ["pipeline"] }, null]))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(400, "invalid_request", "m", { path: ["rules", 0] }))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(401, "invalid_api_token", "m", [{ path: ["rules", 0, "kind"] }]))).toBeUndefined();
    expect(specRuleRefusal(new TelfloApiError(403, "insufficient_access", "m", { ruleIndex: 0 }))).toBeUndefined();
  });
});
