import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TelfloApi, TelfloApiOptions } from "@telflo/client";
import { saveCredentials } from "@telflo/login";
import { fakeApi } from "../tests/support.js";
import { sessionOf, userAgent } from "./session.js";

/* The login the server starts with: @telflo/login's rules, as the CLI's. Tokens are made at run time, checked as booleans only. */

const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const token = () => `tf_${randomBytes(32).toString("base64url")}`;

function capture() {
  const made: TelfloApiOptions[] = [];
  const api = fakeApi();
  return { made, api, createApi: (options: TelfloApiOptions) => (made.push(options), api as unknown as TelfloApi) };
}

describe("sessionOf", () => {
  it("is unusable with no login, saying how to sign in, and makes no client", () => {
    const { made, createApi } = capture();
    const session = sessionOf({ env: { TELFLO_CLI_CONFIG_DIR: process.env.TELFLO_CLI_CONFIG_DIR }, createApi });
    expect(session).toMatchObject({ kind: "unusable", problem: { kind: "auth", message: "Not logged in: run telflo login (or set TELFLO_TOKEN)." } });
    expect(made).toHaveLength(0);
  });

  it("takes TELFLO_TOKEN with TELFLO_SERVER, with its User-Agent; a personal token names TELFLO_ORG once /whoami says it's a person's", async () => {
    const { made, api, createApi } = capture();
    const value = token();
    api.session.whoami.mockResolvedValue({ kind: "person", tokenName: "laptop", access: "write", organizationId: null } as never);
    const session = sessionOf({ env: { TELFLO_TOKEN: value, TELFLO_SERVER: "https://telflo.example", TELFLO_ORG: ORGANIZATION }, createApi });
    expect(session.kind).toBe("ready");
    expect(made[0]?.baseUrl).toBe("https://telflo.example");
    expect(made[0]?.token === value).toBe(true);
    expect(made[0]?.userAgent).toBe(userAgent());
    expect(userAgent()).toMatch(/^telflo-mcp\/\d+\.\d+\.\d+ node\/\S+ \S+$/);
    expect(await (made[0]?.organizationId as () => Promise<string | undefined>)()).toBe(ORGANIZATION);
  });

  it("takes the CLI's stored login: its server and token, a service account's with no organization", async () => {
    const { made, createApi } = capture();
    const value = token();
    saveCredentials({ version: 1, server: "https://stored.example", token: value, kind: "service_account", tokenName: "ci", organizationId: ORGANIZATION });
    const session = sessionOf({ createApi });
    expect(session.kind === "ready" && session.client.server).toBe("https://stored.example");
    expect(made[0]?.token === value).toBe(true);
    expect(await (made[0]?.organizationId as () => Promise<string | undefined>)()).toBeUndefined();
  });

  it("is unusable for a login its rules refuse: TELFLO_TOKEN without TELFLO_SERVER, a plain-http server", () => {
    const { createApi } = capture();
    expect(sessionOf({ env: { TELFLO_TOKEN: token() }, createApi })).toMatchObject({ kind: "unusable", problem: { kind: "usage" } });
    expect(sessionOf({ env: { TELFLO_TOKEN: token(), TELFLO_SERVER: "http://telflo.example" }, createApi })).toMatchObject({ kind: "unusable", problem: { kind: "usage" } });
  });
});
