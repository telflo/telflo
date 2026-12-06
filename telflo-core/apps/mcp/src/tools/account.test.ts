import { describe, expect, it } from "vitest";
import { call, connect, fakeApi, readySession, refusal, SERVER } from "../../tests/support.js";

/* whoami, list_organizations, list_flows and get_flow. */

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
