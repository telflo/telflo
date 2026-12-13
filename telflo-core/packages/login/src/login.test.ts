import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveCredentials, type Credentials } from "./credentials.js";
import { LoginError } from "./errors.js";
import {
  ENVIRONMENT_TOKEN_MALFORMED_MESSAGE,
  NOT_LOGGED_IN_MESSAGE,
  organizationOf,
  OTHER_SERVER_MESSAGE,
  PERSON_ORGANIZATION_NEEDED_MESSAGE,
  requireLogin,
  resolveLogin,
  SERVICE_ACCOUNT_ORGANIZATION_MESSAGE,
} from "./login.js";
import { NO_SERVER_MESSAGE } from "./server.js";

/*
 * Which login a tool runs with, and the origin rule: a token goes only to
 * the origin it was entered for. Tokens are made at run time and checked with
 * boolean canaries only.
 */

const STORED_SERVER = "https://stored.example";
const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const OTHER_ORGANIZATION = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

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


beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "telflo-context-"));
  env = { TELFLO_CLI_CONFIG_DIR: join(root, "config") };
  storedToken = `tf_${randomBytes(32).toString("base64url")}`;
  environmentToken = `tf_${randomBytes(32).toString("base64url")}`;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("resolveLogin", () => {
  it("answers null with no file and no TELFLO_TOKEN; requireLogin exits 3", () => {
    expect(resolveLogin(env)).toBeNull();
    const error = refusalOf(() => requireLogin(env));
    expect(error.message).toBe(NOT_LOGGED_IN_MESSAGE);
    expect(error.kind).toBe("auth");
  });

  it("reads the file: its token for its server and its organization", () => {
    store();
    const login = requireLogin(env);
    expect(login.source).toBe("file");
    expect(login.server).toBe(STORED_SERVER);
    expect(login.token === storedToken).toBe(true);
    expect(login.organizationId).toBe(ORGANIZATION);
    expect(login.kind).toBe("person");
  });

  it("lets TELFLO_ORG override a person's organization for one shell, canonicalized", () => {
    store();
    expect(requireLogin({ ...env, TELFLO_ORG: OTHER_ORGANIZATION.toUpperCase() }).organizationId).toBe(OTHER_ORGANIZATION);
    expect(refusalOf(() => requireLogin({ ...env, TELFLO_ORG: "not-an-id" })).kind).toBe("usage");
  });

  it("refuses TELFLO_ORG for a service account's token", () => {
    store({ kind: "service_account" });
    expect(requireLogin(env).organizationId).toBe(ORGANIZATION);
    expect(refusalOf(() => requireLogin({ ...env, TELFLO_ORG: OTHER_ORGANIZATION })).message).toBe(SERVICE_ACCOUNT_ORGANIZATION_MESSAGE);
  });

  it("refuses TELFLO_SERVER naming another origin than the stored token's (the origin rule)", () => {
    store();
    const error = refusalOf(() => requireLogin({ ...env, TELFLO_SERVER: "https://other.example" }));
    expect(error.message.includes(storedToken)).toBe(false);
    expect(error.message).toBe(OTHER_SERVER_MESSAGE(STORED_SERVER, "https://other.example"));
    expect(error.kind).toBe("auth");
    expect(requireLogin({ ...env, TELFLO_SERVER: "https://STORED.example/" }).server).toBe(STORED_SERVER);
  });

  it("takes TELFLO_TOKEN over the file, with TELFLO_SERVER only: never the stored server, and no default", () => {
    store();
    const noServer = refusalOf(() => requireLogin({ ...env, TELFLO_TOKEN: environmentToken }));
    expect(noServer.message).toBe(NO_SERVER_MESSAGE);
    expect(noServer.kind).toBe("usage");
    expect(noServer.message.includes(environmentToken)).toBe(false);
    const fromEnvironment = requireLogin({ ...env, TELFLO_TOKEN: environmentToken, TELFLO_SERVER: "https://env.example" });
    expect(fromEnvironment.source).toBe("environment");
    expect(fromEnvironment.server).toBe("https://env.example");
    expect(fromEnvironment.token === environmentToken).toBe(true);
    expect(fromEnvironment.kind).toBeUndefined();
    expect(fromEnvironment.organizationId).toBeUndefined();
    const withServer = requireLogin({ ...env, TELFLO_TOKEN: environmentToken, TELFLO_SERVER: "http://localhost:50080", TELFLO_ORG: ORGANIZATION });
    expect(withServer.server).toBe("http://localhost:50080");
    expect(withServer.organizationId).toBe(ORGANIZATION);
  });

  it("trims TELFLO_TOKEN as login trims its input", () => {
    const login = requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: `  ${environmentToken}\n` });
    expect(login.token === environmentToken).toBe(true);
    expect(resolveLogin({ ...env, TELFLO_TOKEN: " \n" })).toBeNull();
  });

  it("refuses a malformed TELFLO_TOKEN without echoing it", () => {
    const malformed = `tf_${randomBytes(8).toString("hex")}`;
    const error = refusalOf(() => requireLogin({ ...env, TELFLO_TOKEN: malformed }));
    expect(error.message.includes(malformed)).toBe(false);
    expect(error.message).toBe(ENVIRONMENT_TOKEN_MALFORMED_MESSAGE);
    expect(error.kind).toBe("usage");
  });

  it("refuses a plain-http TELFLO_SERVER with TELFLO_TOKEN (the HTTPS rule)", () => {
    expect(refusalOf(() => requireLogin({ ...env, TELFLO_TOKEN: environmentToken, TELFLO_SERVER: "http://telflo.example" })).kind).toBe("usage");
  });
});

describe("organizationOf: the organization a login's requests name", () => {
  const kindIs = (kind: "person" | "service_account") => {
    const asked: number[] = [];
    return { asked, ask: async () => (asked.push(1), kind) };
  };

  it("names the file's person's organization, and none for a service account's token, asking nothing", async () => {
    store();
    const person = kindIs("person");
    expect(await organizationOf(requireLogin(env), person.ask)()).toBe(ORGANIZATION);
    store({ kind: "service_account" });
    expect(await organizationOf(requireLogin(env), person.ask)()).toBeUndefined();
    expect(person.asked).toHaveLength(0);
  });

  it("asks once for TELFLO_TOKEN's kind: a person's names TELFLO_ORG, and refuses without it", async () => {
    const person = kindIs("person");
    const named = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }), person.ask);
    expect([await named(), await named()]).toEqual([ORGANIZATION, ORGANIZATION]);
    expect(person.asked).toHaveLength(1);
    const unnamed = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }), person.ask);
    await expect(unnamed()).rejects.toMatchObject({ message: PERSON_ORGANIZATION_NEEDED_MESSAGE, kind: "usage" });
  });

  it("names none for a service account's TELFLO_TOKEN, refuses TELFLO_ORG with it, and lets the kind's own refusal through", async () => {
    const account = kindIs("service_account");
    expect(await organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }), account.ask)()).toBeUndefined();
    const withOrg = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }), account.ask);
    await expect(withOrg()).rejects.toMatchObject({ message: SERVICE_ACCOUNT_ORGANIZATION_MESSAGE, kind: "usage" });
    const refused = new Error("refused");
    const failing = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken }), () => Promise.reject(refused));
    await expect(failing()).rejects.toBe(refused);
  });

  it("asks again after a failed ask, then keeps the answer", async () => {
    const refused = new Error("refused");
    let asks = 0;
    const ask = async () => {
      asks += 1;
      if (asks === 1) throw refused;
      return "person" as const;
    };
    const named = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }), ask);
    await expect(named()).rejects.toBe(refused);
    expect([await named(), await named()]).toEqual([ORGANIZATION, ORGANIZATION]);
    expect(asks).toBe(2);
  });

  it("shares one ask between concurrent requests, failed or not", async () => {
    const refused = new Error("refused");
    let asks = 0;
    const ask = async () => {
      asks += 1;
      if (asks === 1) throw refused;
      return "person" as const;
    };
    const named = organizationOf(requireLogin({ ...env, TELFLO_SERVER: "https://env.example", TELFLO_TOKEN: environmentToken, TELFLO_ORG: ORGANIZATION }), ask);
    const first = await Promise.allSettled([named(), named()]);
    expect(first.map((settled) => settled.status)).toEqual(["rejected", "rejected"]);
    expect(await Promise.all([named(), named()])).toEqual([ORGANIZATION, ORGANIZATION]);
    expect(asks).toBe(2);
  });
});
