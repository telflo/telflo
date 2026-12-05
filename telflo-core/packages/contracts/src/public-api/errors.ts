/*
 * The public surface's own error codes, named once so a misspelled code is a
 * type error. Every other refusal of `/api/public/v1/` reuses the platform's
 * existing codes: the token check's `invalid_api_token`,
 * `organization_access_denied`, the areas' own (`configuration_invalid` is the
 * configurations', and `test_run_output_not_found` the test runs'), and the
 * generic ones. Messages are fixed words: never a name, a YAML, a rule, a
 * sample or a downstream service's text.
 */

export const PUBLIC_API_ERROR_CODES = [
  "insufficient_access",
  "organization_required",
  "ottl_lint_unavailable",
  "precondition_failed",
] as const;

export type PublicApiErrorCode = (typeof PUBLIC_API_ERROR_CODES)[number];

/** A read token on a `write` route (403). */
export const INSUFFICIENT_ACCESS_MESSAGE = "This token can't make changes.";
/** A personal token without a well-formed `X-Telflo-Org` where one is needed (400). */
export const ORGANIZATION_REQUIRED_MESSAGE = "Send the organization's id in X-Telflo-Org.";
/** The OTTL evaluator couldn't lint, whatever the reason (503). Never the reason itself. */
export const OTTL_LINT_UNAVAILABLE_MESSAGE = "OTTL lint is unavailable right now. Try again shortly.";

/**
 * A write whose `If-Match` names no tag the resource has now (412): it
 * changed since the caller read it. Nothing was written.
 */
export const PRECONDITION_FAILED_MESSAGE = "This changed since it was read. Nothing was saved: read it again, then retry.";

/** Each code's words, as the API answers them. */
export const PUBLIC_API_ERROR_MESSAGES: Readonly<Record<PublicApiErrorCode, string>> = {
  insufficient_access: INSUFFICIENT_ACCESS_MESSAGE,
  organization_required: ORGANIZATION_REQUIRED_MESSAGE,
  ottl_lint_unavailable: OTTL_LINT_UNAVAILABLE_MESSAGE,
  precondition_failed: PRECONDITION_FAILED_MESSAGE,
};
