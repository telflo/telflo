import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TelfloApi } from "@telflo/client";
import { saveCredentials } from "@telflo/login";
import { sessionOf } from "../session.js";
import { call, connect, fakeApi, readySession, refusal, SERVER, type FakeApi } from "../../tests/support.js";

/* whoami, list_organizations, list_flows and get_flow. */

const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const OWN_ORGANIZATION = "5f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
const token = () => `tf_${randomBytes(32).toString("base64url")}`;

/** whoami's answer for the login sessionOf finds (the environment's, else the stored one), over a fake API. */
async function whoamiFor(api: FakeApi, env: NodeJS.ProcessEnv = process.env) {
  const session = sessionOf({ env, createApi: () => api as unknown as TelfloApi });
  return (await call(await connect(session), "whoami")).structured;
}

describe("whoami's organization: the one the server acts in", () => {
  it("a personal token from the environment reports TELFLO_ORG, though /whoami has none; without TELFLO_ORG, null", async () => {
    const api = fakeApi();
    api.session.whoami.mockResolvedValue({ kind: "person", tokenName: "e2e", access: "write", organizationId: null } as never);
    const env = { TELFLO_TOKEN: token(), TELFLO_SERVER: SERVER, TELFLO_ORG: ORGANIZATION };
    expect(await whoamiFor(api, env)).toEqual({ server: SERVER, kind: "person", tokenName: "e2e", access: "write", organizationId: ORGANIZATION });
    expect(await whoamiFor(api, { TELFLO_TOKEN: token(), TELFLO_SERVER: SERVER })).toMatchObject({ kind: "person", organizationId: null });
  });

  it("a stored personal login reports its stored organization", async () => {
    const api = fakeApi();
    api.session.whoami.mockResolvedValue({ kind: "person", tokenName: "laptop", access: "read", organizationId: null } as never);
    saveCredentials({ version: 1, server: SERVER, token: token(), kind: "person", tokenName: "laptop", organizationId: ORGANIZATION });
    expect(await whoamiFor(api)).toMatchObject({ server: SERVER, kind: "person", organizationId: ORGANIZATION });
  });

  it("a service account's token reports its own organization, from /whoami", async () => {
    const api = fakeApi();
    api.session.whoami.mockResolvedValue({ kind: "service_account", tokenName: "ci", access: "write", organizationId: OWN_ORGANIZATION } as never);
    expect(await whoamiFor(api, { TELFLO_TOKEN: token(), TELFLO_SERVER: SERVER })).toMatchObject({ kind: "service_account", organizationId: OWN_ORGANIZATION });
    saveCredentials({ version: 1, server: SERVER, token: token(), kind: "service_account", tokenName: "ci", organizationId: OWN_ORGANIZATION });
    expect(await whoamiFor(api)).toMatchObject({ kind: "service_account", organizationId: OWN_ORGANIZATION });
  });
});

describe("the account's and the catalog's tools", () => {
  it("whoami names the server and the token: never the token itself", async () => {
    const api = fakeApi();
    api.session.whoami.mockResolvedValue({ kind: "service_account", tokenName: "ci", access: "read", organizationId: "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b" } as never);
    const answer = await call(await connect(readySession(api)), "whoami");
    expect(answer.structured).toEqual({ server: SERVER, kind: "service_account", tokenName: "ci", access: "read", organizationId: "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b" });
    expect(JSON.parse(answer.text)).toEqual(answer.structured);
  });

  it("lists organizations and flows as { items }, and reads a flow by its slug; a 404 is a tool error", async () => {
    const api = fakeApi();
    api.organizations.list.mockResolvedValue({ items: [{ id: "o1", name: "Acme", type: "group", role: "admin" }], nextCursor: null } as never);
    api.flows.list.mockResolvedValue({ items: [{ slug: "otel-to-clickstack" }], nextCursor: null } as never);
    api.flows.get.mockResolvedValue({ slug: "otel-to-clickstack", yaml: "receivers: {}", description: "# Why" } as never);
    const client = await connect(readySession(api));
    expect((await call(client, "list_organizations")).structured).toEqual({ items: [{ id: "o1", name: "Acme", type: "group", role: "admin" }] });
    expect((await call(client, "list_flows")).structured).toEqual({ items: [{ slug: "otel-to-clickstack" }] });
    expect((await call(client, "get_flow", { slug: "otel-to-clickstack" })).structured).toMatchObject({ yaml: "receivers: {}" });
    expect(api.flows.get).toHaveBeenCalledWith("otel-to-clickstack");
    api.flows.get.mockRejectedValue(refusal(404, "flow_not_found", "Flow not found."));
    expect(await call(client, "get_flow", { slug: "nope" })).toMatchObject({ isError: true, structured: { error: { code: "flow_not_found", status: 404 } } });
  });
});
