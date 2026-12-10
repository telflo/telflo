/*
 * What every tool calls: the API and its workflows for the login the server
 * started with (`@telflo/login`'s rules, as the CLI's: TELFLO_TOKEN with
 * TELFLO_SERVER and TELFLO_ORG, else the CLI's stored login). A server with
 * no usable login still starts: each tool then answers that login's
 * problem, so the person can fix it without the host losing the server.
 *
 * The client sends the User-Agent `telflo-mcp/<version> node/<version>
 * <platform>`, and is only made for an origin the HTTPS rule accepts. It
 * logs nothing: on stdio, stdout is the protocol's, and nothing is written
 * to stderr either.
 */

import { createTelfloApi, createWorkflows, type TelfloApi, type TelfloApiOptions, type Workflows } from "@telflo/client";
import { LoginError, organizationOf, resolveLogin, serverOrigin, NOT_LOGGED_IN_MESSAGE } from "@telflo/login";
import { VERSION } from "./version.js";

/** A login the server can use: the server it reaches, its API and the workflows over it. */
export interface Signedin {
  server: string;
  /**
   * The login's organization: TELFLO_ORG, else the stored login's; null
   * when neither names one. A person's token acts in it; a service
   * account's acts in its own, which /whoami names.
   */
  organizationId: string | null;
  api: TelfloApi;
  workflows: Workflows;
}

/** The server's login: usable, or the problem each tool answers. */
export type Session = { kind: "ready"; client: Signedin } | { kind: "unusable"; problem: LoginError };

/** The User-Agent every request sends. */
export function userAgent(): string {
  return `telflo-mcp/${VERSION} node/${process.versions.node} ${process.platform}`;
}

export interface SessionOptions {
  env?: NodeJS.ProcessEnv;
  /** Tests only: what makes the TelfloApi (a fake, which sees no HTTP). */
  createApi?: (options: TelfloApiOptions) => TelfloApi;
}

/** The session for the environment's login, or the reason there is none. Never throws a LoginError. */
export function sessionOf(options: SessionOptions = {}): Session {
  const createApi = options.createApi ?? createTelfloApi;
  try {
    const login = resolveLogin(options.env ?? process.env);
    if (login === null) return { kind: "unusable", problem: new LoginError(NOT_LOGGED_IN_MESSAGE, "auth") };
    // The HTTPS rule, as the CLI's client holds it: an origin it accepts, nothing else.
    const server = serverOrigin(login.server);
    const api: TelfloApi = createApi({
      baseUrl: server,
      token: login.token,
      organizationId: organizationOf(login, async () => (await api.session.whoami()).kind),
      userAgent: userAgent(),
    });
    return { kind: "ready", client: { server, organizationId: login.organizationId ?? null, api, workflows: createWorkflows({ api }) } };
  } catch (error) {
    if (error instanceof LoginError) return { kind: "unusable", problem: error };
    throw error;
  }
}
