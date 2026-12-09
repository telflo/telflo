/*
 * The client a command runs with, for the login `@telflo/login` resolves:
 * its token to its server only, and `X-Telflo-Org` for a person's token
 * (organizationOf; for TELFLO_TOKEN, the token's /whoami asked once, the
 * first time a route needs the organization).
 */

import { chooseServer, organizationOf, requireLogin, type Login } from "@telflo/login";
import { createClient, type Client, type ClientClock } from "./client.js";

/** The client for a login. */
export function clientFor(login: Login, clock: ClientClock = {}): Client {
  const client: Client = createClient(
    {
      server: login.server,
      token: login.token,
      organizationId: organizationOf(login, async () => (await client.api.session.whoami()).kind),
    },
    clock,
  );
  return client;
}

/** The logged-in client, or exit 3. */
export function requireClient(env: NodeJS.ProcessEnv = process.env, clock: ClientClock = {}): Client {
  return clientFor(requireLogin(env), clock);
}

/** A client with no token, for the open routes (the anonymous validate): `TELFLO_SERVER`, else exit 2. */
export function anonymousClient(env: NodeJS.ProcessEnv = process.env, clock: ClientClock = {}): Client {
  return createClient({ server: chooseServer(undefined, env, undefined) }, clock);
}
