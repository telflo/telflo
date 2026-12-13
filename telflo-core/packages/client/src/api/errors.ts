/*
 * The client's errors, in fixed words. None holds a reply's body, a header,
 * the token or a URL: a message is the API's own (its error envelope's
 * `message`, flattened and cut) or the client's words for what happened.
 * A tool maps them to its own output: the CLI to an exit code, the MCP
 * server to a tool error.
 */

/** A reply the client can't use: a refusal that isn't the envelope, or a 2xx that isn't the JSON or page it answers. */
export const UNEXPECTED_REPLY_MESSAGE = (status: number): string => `Unexpected reply (HTTP ${status}).`;

/** The API's words beyond this length are cut: a reply's message is shown, never trusted to be short. */
const MAXIMUM_MESSAGE_LENGTH = 500;

/** Control characters out and the length capped, so a message is safe to print or hand to a model. */
export function printableMessage(message: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return flat.length > MAXIMUM_MESSAGE_LENGTH ? `${flat.slice(0, MAXIMUM_MESSAGE_LENGTH)}…` : flat;
}

/**
 * A refusal the API, or something in front of it, answered: a status
 * outside 2xx. `code` is the error envelope's (`configuration_not_found`),
 * or null when the reply wasn't the envelope (a gateway's HTML 502).
 * `details` are the envelope's, kept for callers that read them (a
 * `configuration_invalid`'s errors, a rule's index). `retryAfterSeconds` is
 * a 429's, when it gave one.
 */
export class TelfloApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly details: unknown = undefined,
    readonly retryAfterSeconds: number | undefined = undefined,
  ) {
    super(message);
    this.name = "TelfloApiError";
  }
}

/** Why a request got no usable reply. */
export type TelfloTransportErrorKind = "timeout" | "unreachable" | "redirect" | "reply_too_large" | "invalid_reply";

/**
 * A request that got no usable reply: it timed out, the server couldn't be
 * reached, it answered a redirect (never followed, so the token never goes
 * elsewhere), its reply was over the size cap, or a 2xx reply wasn't the
 * JSON the operation answers.
 */
export class TelfloTransportError extends Error {
  constructor(
    readonly kind: TelfloTransportErrorKind,
    message: string,
    readonly status: number | undefined = undefined,
  ) {
    super(message);
    this.name = "TelfloTransportError";
  }
}

/** An argument the client refuses before its request is sent: an id of `.` or `..`, which a URL would resolve away. */
export class TelfloArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelfloArgumentError";
  }
}
