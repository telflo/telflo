/*
 * The CLI's way to the public API: `@telflo/client`'s TelfloApi and its
 * Workflows, made for a login (`context.ts`) with the CLI's own choices.
 * The client sends the token, `X-Telflo-Org`, the timeouts, the reply caps,
 * the 429 retries, and follows no redirect; the CLI adds:
 *
 * - its User-Agent: `telflo-cli/<version> node/<version> <platform>`;
 * - one stderr note per wait after a 429 (`writeNote`: JSON with `--json`);
 * - the HTTPS rule (`server.ts`): a client is only ever made for an origin
 *   that rule accepts.
 *
 * Commands never build requests: each calls a workflow or one TelfloApi
 * method. Tests set a fake TelfloApi (`setApiFactory`), so a command's test
 * never sees HTTP.
 */

import { createTelfloApi, createWorkflows, type Sleep, type TelfloApi, type TelfloApiOptions, type Workflows } from "@telflo/client";
import { EXIT, ExitError, writeNote } from "./output.js";
import { serverOrigin } from "@telflo/login";
import { VERSION } from "./version.js";

export const RATE_LIMIT_WAIT_LINE = (seconds: number): string => `Rate limited: retrying in ${seconds} s.`;
export const NOT_AN_ORIGIN_MESSAGE = "The server must be an origin such as https://telflo.example.com.";

/** What a command calls: the API's operations, the workflows over them, and the server they reach. */
export interface Client {
  server: string;
  api: TelfloApi;
  workflows: Workflows;
}

export interface ClientOptions {
  /** The server's origin, as `serverOrigin` answers it. */
  server: string;
  /** None: the client calls the open routes only (the anonymous validate). */
  token?: string | undefined;
  /** The organization a person's token acts in, asked before each request that sends `X-Telflo-Org`. */
  organizationId?: (() => Promise<string | undefined>) | undefined;
}

/** The waits' clock: a 429's and a test run's polling (a test's fake one never waits). */
export interface ClientClock {
  sleep?: Sleep | undefined;
  now?: (() => number) | undefined;
}

/** The User-Agent every request sends. */
export function userAgent(): string {
  return `telflo-cli/${VERSION} node/${process.versions.node} ${process.platform}`;
}

type ApiFactory = (options: TelfloApiOptions) => TelfloApi;

let apiFactory: ApiFactory = createTelfloApi;

/** Tests only: what makes each client's TelfloApi (a fake, which sees no HTTP); none restores createTelfloApi. */
export function setApiFactory(factory?: ApiFactory): void {
  apiFactory = factory ?? createTelfloApi;
}

/** The API and its workflows for a server, a token and an organization. */
export function createClient(options: ClientOptions, clock: ClientClock = {}): Client {
  if (serverOrigin(options.server) !== options.server) throw new ExitError(NOT_AN_ORIGIN_MESSAGE, EXIT.USAGE);
  const api = apiFactory({
    baseUrl: options.server,
    token: options.token,
    organizationId: options.organizationId,
    userAgent: userAgent(),
    sleep: clock.sleep,
    onRateLimitWait: (seconds) => writeNote(RATE_LIMIT_WAIT_LINE(seconds)),
  });
  return { server: options.server, api, workflows: createWorkflows({ api, sleep: clock.sleep, now: clock.now }) };
}
