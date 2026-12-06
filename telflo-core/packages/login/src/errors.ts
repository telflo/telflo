/**
 * A login refused, in fixed words: what is wrong with how the tool was
 * asked to sign in (`usage`: a malformed TELFLO_TOKEN, a server that isn't
 * an origin), with the login itself (`auth`: none stored, another server's,
 * a credentials file another user could read), or something the tool did
 * wrong (`failure`). The CLI ends it with an exit code (2, 3, 1); the MCP
 * server answers it as a tool error. Its message never holds a token.
 */
export type LoginErrorKind = "usage" | "auth" | "failure";

export class LoginError extends Error {
  constructor(
    message: string,
    readonly kind: LoginErrorKind,
  ) {
    super(message);
    this.name = "LoginError";
  }
}
