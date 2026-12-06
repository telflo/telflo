/*
 * A tool's failure as a tool error (`isError: true`), in fixed words: the
 * API's refusal (its message, code and status), no usable reply, an
 * argument or a test spec refused, a login refused, and the workflows'
 * errors in the server's own words, each naming the tool or the argument
 * that is the way on. Never a reply's body; a `tf_` token anywhere in the
 * words is replaced.
 */

import type { CallToolResult } from "@modelcontextprotocol/server";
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

export const SIGN_IN_AGAIN = "Sign in again: run telflo login, or give the server a new TELFLO_TOKEN.";
export const READ_ONLY_TOKEN_MESSAGE = "This token is read-only: it can't make changes.";
export const UNEXPECTED_FAILURE_MESSAGE = "Something went wrong in the Telflo MCP server.";
export const NOT_PUBLISHED_MESSAGE = (configurationId: string): string =>
  `Configuration ${configurationId} has no published version: publish one first (publish_configuration_version, or push_configuration_version with publish), or pass version.`;
export const SEVERAL_SERVING_MESSAGE = (groupIds: readonly string[]): string =>
  `Several groups of the fleet serve this configuration: pass group_id, one of ${groupIds.join(", ")}.`;
export const NO_GROUP_SERVES_MESSAGE = (fleetId: string): string =>
  `No group of fleet ${fleetId} serves this configuration, and its Default group serves another: pass group_id (list_groups), or make one with create_group.`;

/** A failure's words, code and HTTP status, as a tool error's text and structure carry them. */
export interface Failure {
  message: string;
  code: string;
  status: number | null;
}

/** A `tf_` token anywhere in a text, replaced. */
export function withoutTokens(text: string): string {
  return text.replace(/tf_[A-Za-z0-9_-]+/g, "tf_…");
}

function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** What a failure says. Anything the server doesn't know is fixed words: its own message could quote anything. */
export function failureOf(error: unknown): Failure {
  if (error instanceof TelfloApiError) {
    const code = error.code ?? "api_error";
    if (error.status === 401) return { message: `${sentence(error.message)} ${SIGN_IN_AGAIN}`, code, status: 401 };
    if (error.status === 403 && error.code === "insufficient_access") return { message: READ_ONLY_TOKEN_MESSAGE, code, status: 403 };
    return { message: error.message, code, status: error.status };
  }
  if (error instanceof TelfloTransportError) return { message: error.message, code: error.kind, status: null };
  if (error instanceof TelfloArgumentError) return { message: error.message, code: "invalid_argument", status: null };
  if (error instanceof TestSpecError) {
    const refusal = error.cause instanceof TelfloApiError ? error.cause : undefined;
    return { message: error.message, code: refusal?.code ?? "invalid_test_spec", status: refusal?.status ?? null };
  }
  if (error instanceof LoginError) return { message: error.message, code: `login_${error.kind}`, status: null };
  if (error instanceof SavedNotPublished) {
    const cause = failureOf(error.cause);
    return { ...cause, message: `Saved v${error.versionNumber}, but couldn't publish it: ${cause.message}` };
  }
  if (error instanceof NothingPublished) return { message: NOT_PUBLISHED_MESSAGE(error.configurationId), code: "nothing_published", status: null };
  if (error instanceof AmbiguousGroup) return { message: SEVERAL_SERVING_MESSAGE(error.groupIds), code: "collector_group_ambiguous", status: null };
  if (error instanceof NoGroupServes) return { message: NO_GROUP_SERVES_MESSAGE(error.fleetId), code: "no_group_serves", status: null };
  if (error instanceof NoSuchVersion) return { message: error.message, code: "configuration_version_not_found", status: null };
  if (error instanceof RunTimedOut) return { message: error.message, code: "test_run_not_ended", status: null };
  return { message: UNEXPECTED_FAILURE_MESSAGE, code: "internal_error", status: null };
}

/** A tool error: the words as text (with the code and status), the same as structure. */
export function errorResult(error: unknown): CallToolResult {
  const failure = failureOf(error);
  const message = withoutTokens(failure.message);
  const where = failure.status === null ? failure.code : `${failure.code}, HTTP ${failure.status}`;
  return {
    isError: true,
    content: [{ type: "text", text: `${message} (${withoutTokens(where)})` }],
    structuredContent: { error: { message, code: withoutTokens(failure.code), status: failure.status } },
  };
}
