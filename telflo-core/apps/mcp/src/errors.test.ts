import { describe, expect, it } from "vitest";
import {
  AmbiguousGroup,
  NoGroupServes,
  NoSuchVersion,
  NothingPublished,
  RunTimedOut,
  SavedNotPublished,
  TelfloApiError,
  TelfloArgumentError,
  TelfloTransportError,
  TestSpecError,
} from "@telflo/client";
import { LoginError } from "@telflo/login";
import { errorResult, failureOf, NO_GROUP_SERVES_MESSAGE, NOT_PUBLISHED_MESSAGE, READ_ONLY_TOKEN_MESSAGE, SEVERAL_SERVING_MESSAGE, SIGN_IN_AGAIN, UNEXPECTED_FAILURE_MESSAGE } from "./errors.js";

/* A failure's words as a tool error: fixed words, each naming the way on, never a token. */

const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

describe("failureOf", () => {
  it("words the API's refusals: a 401 says to sign in again, a read token's 403 that it's read-only, the rest as the API said", () => {
    expect(failureOf(new TelfloApiError(401, "invalid_api_token", "Missing or invalid API token"))).toEqual({
      message: `Missing or invalid API token. ${SIGN_IN_AGAIN}`,
      code: "invalid_api_token",
      status: 401,
    });
    expect(failureOf(new TelfloApiError(403, "insufficient_access", "No."))).toEqual({ message: READ_ONLY_TOKEN_MESSAGE, code: "insufficient_access", status: 403 });
    expect(failureOf(new TelfloApiError(404, "configuration_not_found", "Configuration not found."))).toEqual({
      message: "Configuration not found.",
      code: "configuration_not_found",
      status: 404,
    });
    expect(failureOf(new TelfloApiError(502, null, "The server couldn't be reached (502)."))).toMatchObject({ code: "api_error", status: 502 });
  });

  it("words no usable reply, a refused argument, a test spec, and a login", () => {
    expect(failureOf(new TelfloTransportError("timeout", "The server didn't answer within 30 s."))).toEqual({ message: "The server didn't answer within 30 s.", code: "timeout", status: null });
    expect(failureOf(new TelfloArgumentError("A name or id can't be . or .."))).toMatchObject({ code: "invalid_argument" });
    expect(failureOf(new TestSpecError("pipeline is needed.", "pipeline"))).toEqual({ message: "test spec: pipeline is needed.", code: "invalid_test_spec", status: null });
    const cause = new TelfloApiError(400, "validation_rule_invalid", "A rule is not valid.");
    expect(failureOf(new TestSpecError("rules[0] isn't a valid rule.", "rules[0]", { cause }))).toMatchObject({ code: "validation_rule_invalid", status: 400 });
    expect(failureOf(new LoginError("Not logged in.", "auth"))).toEqual({ message: "Not logged in.", code: "login_auth", status: null });
  });

  it("words the workflows' errors, each naming the tool or the argument that is the way on", () => {
    expect(failureOf(new NothingPublished(ID))).toEqual({ message: NOT_PUBLISHED_MESSAGE(ID), code: "nothing_published", status: null });
    expect(NOT_PUBLISHED_MESSAGE(ID)).toContain("publish_configuration_version");
    expect(failureOf(new AmbiguousGroup(ID, ["a", "b"]))).toEqual({ message: SEVERAL_SERVING_MESSAGE(["a", "b"]), code: "collector_group_ambiguous", status: null });
    expect(SEVERAL_SERVING_MESSAGE(["a"])).toContain("group_id");
    expect(failureOf(new NoGroupServes(ID))).toEqual({ message: NO_GROUP_SERVES_MESSAGE(ID), code: "no_group_serves", status: null });
    expect(failureOf(new NoSuchVersion(ID, 9))).toMatchObject({ code: "configuration_version_not_found" });
    expect(failureOf(new RunTimedOut("r1", 3_000, "running"))).toMatchObject({ code: "test_run_not_ended" });
    expect(failureOf(new SavedNotPublished(4, new TelfloApiError(503, "opamp_server_unavailable", "Unavailable.")))).toEqual({
      message: "Saved v4, but couldn't publish it: Unavailable.",
      code: "opamp_server_unavailable",
      status: 503,
    });
  });

  it("never shows another error's own words", () => {
    expect(failureOf(new Error("boom tf_secret"))).toEqual({ message: UNEXPECTED_FAILURE_MESSAGE, code: "internal_error", status: null });
  });
});

describe("errorResult", () => {
  it("is a tool error: the words with the code and status as text, the same as structure, every token replaced", () => {
    const token = `tf_${"a".repeat(43)}`;
    const result = errorResult(new TelfloApiError(400, "bad", `Refused ${token}`));
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result).includes(token)).toBe(false);
    expect(result.content).toEqual([{ type: "text", text: "Refused tf_… (bad, HTTP 400)" }]);
    expect(result.structuredContent).toEqual({ error: { message: "Refused tf_…", code: "bad", status: 400 } });
  });
});
