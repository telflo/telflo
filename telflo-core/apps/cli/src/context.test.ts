import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refusal, useFakeApi } from "../tests/fake-api.js";
import { anonymousClient, clientFor, requireClient } from "./context.js";
import { NO_SERVER_MESSAGE, PERSON_ORGANIZATION_NEEDED_MESSAGE, requireLogin, saveCredentials, SERVICE_ACCOUNT_ORGANIZATION_MESSAGE, type Credentials } from "@telflo/login";
import { LoginError } from "@telflo/login";

/*
 * The client a command runs with, for its login (@telflo/login's tests hold
 * which login that is). Tokens are made at run time and checked with
 * boolean canaries only.
 */

const STORED_SERVER = "https://stored.example";
const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const OTHER_ORGANIZATION = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

const fake = useFakeApi();
let root: string;
let env: NodeJS.ProcessEnv;
let storedToken: string;
let environmentToken: string;

function store(overrides: Partial<Credentials> = {}): void {
  saveCredentials(
    { version: 1, server: STORED_SERVER, token: storedToken, kind: "person", tokenName: "laptop", organizationId: ORGANIZATION, ...overrides },
    env,
  );
}

function refusalOf(action: () => unknown): LoginError {
  try {
    action();
  } catch (error) {
    if (error instanceof LoginError) return error;
    throw error;
  }
  throw new Error("nothing was refused");
}

async function asyncRefusalOf(promise: Promise<unknown>): Promise<LoginError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof LoginError) return error;
    throw error;
  }
  throw new Error("nothing was refused");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "telflo-context-"));
  env = { TELFLO_CLI_CONFIG_DIR: join(root, "config") };
  storedToken = `tf_${randomBytes(32).toString("base64url")}`;
  environmentToken = `tf_${randomBytes(32).toString("base64url")}`;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("clientFor: the token to its server, the organization for a person", () => {
  /** The client's organization, as it asks before a request that sends X-Telflo-Org. */
  async function organizationOf(index = 0): Promise<string | undefined> {
    return (fake.clients[index]?.organizationId as () => Promise<string | undefined>)();
  }

  function whoamiIs(kind: "person" | "service_account"): void {
    fake.api.session.whoami.mockResolvedValue(
      (kind === "person"
        ? { kind, tokenName: "laptop", access: "write", organizationId: null }
        : { kind, tokenName: "ci", access: "read", organizationId: OTHER_ORGANIZATION }) as never,
    );
  }

  it("makes the client for the file's server and token, naming the person's organization, with no /whoami", async () => {
    store();
    const client = clientFor(requireLogin(env));
    expect(client.server).toBe(STORED_SERVER);
    expect(fake.clients[0]?.baseUrl).toBe(STORED_SERVER);
    expect(fake.clients[0]?.token === storedToken).toBe(true);
    expect(await organizationOf()).toBe(ORGANIZATION);
    expect(fake.api.session.whoami).not.toHaveBeenCalled();
  });

  it("names no organization for a service account's token", async () => {
    store({ kind: "service_account" });
    clientFor(requireLogin(env));
    expect(await organizationOf()).toBeUndefined();
  });

  it("asks /whoami once for TELFLO_TOKEN's kind: a person's names TELFLO_ORG", async () => {
    whoamiIs("person");
    clientFor(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }));
    expect(fake.clients[0]?.baseUrl).toBe("https://env.example");
    expect(await organizationOf()).toBe(ORGANIZATION);
    expect(await organizationOf()).toBe(ORGANIZATION);
    expect(fake.api.session.whoami).toHaveBeenCalledTimes(1);
  });

  it("refuses a person's TELFLO_TOKEN without TELFLO_ORG where a route needs one", async () => {
    whoamiIs("person");
    clientFor(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }));
    expect((await asyncRefusalOf(organizationOf())).message).toBe(PERSON_ORGANIZATION_NEEDED_MESSAGE);
  });

  it("names none for a service account's TELFLO_TOKEN, and refuses TELFLO_ORG with it", async () => {
    whoamiIs("service_account");
    clientFor(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }));
    expect(await organizationOf()).toBeUndefined();
    clientFor(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }));
    expect((await asyncRefusalOf(organizationOf(1))).message).toBe(SERVICE_ACCOUNT_ORGANIZATION_MESSAGE);
  });

  it("lets /whoami's own refusal through when TELFLO_TOKEN's kind can't be learnt", async () => {
    fake.api.session.whoami.mockRejectedValue(refusal(401, "invalid_api_token", "Missing or invalid API token"));
    clientFor(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }));
    await expect(organizationOf()).rejects.toMatchObject({ status: 401 });
  });

  it("requireClient builds the logged-in client", () => {
    store();
    expect(requireClient(env).server).toBe(STORED_SERVER);
    expect(fake.clients[0]?.token === storedToken).toBe(true);
  });
});

describe("anonymousClient (the open routes)", () => {
  it("has no token and no organization, and goes to TELFLO_SERVER (none is exit 2: no default server)", () => {
    expect(anonymousClient({ ...env, TELFLO_SERVER: "http://127.0.0.1:9" }).server).toBe("http://127.0.0.1:9");
    expect(fake.clients[0]?.token).toBeUndefined();
    expect(fake.clients[0]?.organizationId).toBeUndefined();
    expect(refusalOf(() => anonymousClient({})).message).toBe(NO_SERVER_MESSAGE);
  });
});
