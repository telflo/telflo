/*
 * The login a tool runs with: the CLI's commands and the MCP server's tools.
 *
 * - `TELFLO_TOKEN` (scripts) wins over the file, and pairs with
 *   `TELFLO_SERVER` only: never the stored server. Without
 *   `TELFLO_SERVER` it is a usage error (there is no default server).
 * - Otherwise the file's token goes only to the file's server:
 *   `TELFLO_SERVER` naming another origin is refused.
 * - `X-Telflo-Org` goes with a person's token only: the file's
 *   organization, or `TELFLO_ORG` for one shell. A service account's token
 *   has its own; `TELFLO_ORG` is refused for it. For `TELFLO_TOKEN`, whose
 *   kind the CLI doesn't know, `/whoami` is asked once, the first time a
 *   route needs the organization.
 */

import { loadCredentials, TOKEN_PATTERN, type Credentials, type TokenKind } from "./credentials.js";
import { requireId } from "./ids.js";
import { LoginError } from "./errors.js";
import { chooseServer, serverOrigin } from "./server.js";

export const NOT_LOGGED_IN_MESSAGE = "Not logged in: run telflo login (or set TELFLO_TOKEN).";
export const ENVIRONMENT_TOKEN_MALFORMED_MESSAGE = "TELFLO_TOKEN isn't a Telflo token (tf_ and 43 characters).";
export const SERVICE_ACCOUNT_ORGANIZATION_MESSAGE =
  "A service account's token acts in its own organization: unset TELFLO_ORG (and leave out --org).";
export const PERSON_ORGANIZATION_NEEDED_MESSAGE =
  "A personal token in TELFLO_TOKEN needs TELFLO_ORG: set it to the organization's id (telflo org list shows them).";
export const OTHER_SERVER_MESSAGE = (stored: string, requested: string): string =>
  `The stored login is for ${stored}, not ${requested}: run telflo login --server ${requested}.`;

/** Where the login came from. */
export type LoginSource = "file" | "environment";

export interface Login {
  source: LoginSource;
  server: string;
  token: string;
  /** Known for the file's login; for `TELFLO_TOKEN`, only after `/whoami`. */
  kind: TokenKind | undefined;
  /** The file's token name (`TELFLO_TOKEN`'s is unknown until `/whoami`). */
  tokenName: string | undefined;
  /** The organization a person's token acts in (`TELFLO_ORG` over the file's). */
  organizationId: string | undefined;
  /** The file's own login, for commands that rewrite it (`org use`). */
  stored: Credentials | undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

/** `TELFLO_ORG`, canonicalized (a malformed one is exit 2), or undefined. */
export function organizationFromEnvironment(env: NodeJS.ProcessEnv): string | undefined {
  const value = nonEmpty(env.TELFLO_ORG);
  return value === undefined ? undefined : requireId(value, "TELFLO_ORG");
}

/**
 * The login in force, or null when there is none (no `TELFLO_TOKEN`, no
 * file): the anonymous validate's case. Refusals are LoginErrors.
 */
export function resolveLogin(env: NodeJS.ProcessEnv = process.env): Login | null {
  // Trimmed as login's input is: a variable set from a file often ends with a newline.
  const environmentToken = nonEmpty(env.TELFLO_TOKEN?.trim());
  if (environmentToken !== undefined) {
    if (!TOKEN_PATTERN.test(environmentToken)) throw new LoginError(ENVIRONMENT_TOKEN_MALFORMED_MESSAGE, "usage");
    return {
      source: "environment",
      server: chooseServer(undefined, env, undefined),
      token: environmentToken,
      kind: undefined,
      tokenName: undefined,
      organizationId: organizationFromEnvironment(env),
      stored: undefined,
    };
  }
  const stored = loadCredentials(env);
  if (stored === null) return null;
  const requested = nonEmpty(env.TELFLO_SERVER);
  if (requested !== undefined) {
    const origin = serverOrigin(requested);
    if (origin !== stored.server) throw new LoginError(OTHER_SERVER_MESSAGE(stored.server, origin), "auth");
  }
  const fromEnvironment = organizationFromEnvironment(env);
  if (stored.kind === "service_account" && fromEnvironment !== undefined) {
    throw new LoginError(SERVICE_ACCOUNT_ORGANIZATION_MESSAGE, "usage");
  }
  return {
    source: "file",
    server: stored.server,
    token: stored.token,
    kind: stored.kind,
    tokenName: stored.tokenName,
    organizationId: stored.kind === "person" ? (fromEnvironment ?? stored.organizationId) : stored.organizationId,
    stored,
  };
}

/** The login, or exit 3 "Not logged in". */
export function requireLogin(env: NodeJS.ProcessEnv = process.env): Login {
  const login = resolveLogin(env);
  if (login === null) throw new LoginError(NOT_LOGGED_IN_MESSAGE, "auth");
  return login;
}

/** What /whoami says of a token: its kind. */
export type AskTokenKind = () => Promise<TokenKind>;

/**
 * The organization a login's requests name in `X-Telflo-Org`, as a client
 * asks it before each request that sends one: a person's token's (the
 * file's, or `TELFLO_ORG`), none for a service account's. For
 * `TELFLO_TOKEN`, whose kind isn't known, `askKind` (the token's /whoami)
 * is asked the first time, and its answer kept. A failed ask isn't kept:
 * the next request asks again, so a long-running caller (the MCP server)
 * isn't stuck on one network error.
 */
export function organizationOf(login: Login, askKind: AskTokenKind): () => Promise<string | undefined> {
  let kind: Promise<TokenKind> | undefined = login.kind === undefined ? undefined : Promise.resolve(login.kind);
  return async () => {
    if (kind === undefined) {
      const asking = askKind();
      kind = asking;
      // Only this ask is forgotten: a later one that took its place stays.
      asking.catch(() => {
        if (kind === asking) kind = undefined;
      });
    }
    const known = await kind;
    if (known === "service_account") {
      if (login.source === "environment" && login.organizationId !== undefined) throw new LoginError(SERVICE_ACCOUNT_ORGANIZATION_MESSAGE, "usage");
      return undefined;
    }
    if (login.organizationId === undefined) throw new LoginError(PERSON_ORGANIZATION_NEEDED_MESSAGE, "usage");
    return login.organizationId;
  };
}
