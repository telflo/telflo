import { describe, expect, it } from "vitest";
import { call, connect, fakeApi, readySession } from "../../tests/support.js";

/* The fleet tools against a fake TelfloApi, createGroup and assignVersion over it. */

const FLEET = "3e1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const GROUP = "4f2a3b5c-6d7e-4f80-9bac-1d2e3f4a5b6c";
const CONFIG = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

const group = (overrides: Record<string, unknown> = {}) => ({
  id: GROUP,
  fleetId: FLEET,
  name: "Default",
  isDefault: true,
  assignedPublishedVersionId: null,
  configurationId: null,
  versionNumber: null,
  ...overrides,
});

describe("the fleet tools", () => {
  it("lists fleets and a fleet's groups, and creates a fleet (its lifetime only when given)", async () => {
    const api = fakeApi();
    api.fleets.listAll.mockResolvedValue([{ id: FLEET, label: "edge" }] as never);
    api.fleets.listGroups.mockResolvedValue({ items: [group()], nextCursor: null } as never);
    api.fleets.create.mockResolvedValue({ id: FLEET, label: "edge", type: "server", tokenId: "t", tokenExpiresAt: null } as never);
    const client = await connect(readySession(api));
    expect((await call(client, "list_fleets")).structured).toEqual({ items: [{ id: FLEET, label: "edge" }] });
    expect((await call(client, "list_groups", { fleet_id: FLEET })).structured).toEqual({ items: [group()] });
    await call(client, "create_fleet", { label: "edge", type: "server" });
    expect(api.fleets.create).toHaveBeenLastCalledWith({ label: "edge", type: "server" });
    await call(client, "create_fleet", { label: "k8s", type: "kubernetes-supervisor", expires_in: "1y" });
    expect(api.fleets.create).toHaveBeenLastCalledWith({ label: "k8s", type: "kubernetes-supervisor", expiresIn: "1y" });
  });

  it("refuses a fleet type, an expiry and a group role the API doesn't take, before any call (node included)", async () => {
    const api = fakeApi();
    const client = await connect(readySession(api));
    expect((await call(client, "create_fleet", { label: "x", type: "server-supervisor" })).isError).toBe(true);
    expect((await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "x", version: 1, role: "node" })).isError).toBe(true);
    expect(api.fleets.create).not.toHaveBeenCalled();
    expect(api.fleets.createGroup).not.toHaveBeenCalled();
  });

  it("creates a group on the version named: one POST, nothing read", async () => {
    const api = fakeApi();
    const made = group({ name: "gateways", isDefault: false, configurationId: CONFIG, versionNumber: 3 });
    api.fleets.createGroup.mockResolvedValue(made as never);
    const client = await connect(readySession(api));
    const created = await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "gateways", version: 3, role: "gateway", replicas: 2 });
    expect(created.structured).toEqual({ group: made, versionNumber: 3 });
    expect(api.fleets.createGroup).toHaveBeenCalledWith(FLEET, { name: "gateways", configurationId: CONFIG, versionNumber: 3, replicas: 2, role: "gateway" });
    expect(api.configurations.get).not.toHaveBeenCalled();
  });

  it("assigns the version named to the group named: one PATCH, nothing read", async () => {
    const api = fakeApi();
    const assigned = group({ configurationId: CONFIG, versionNumber: 2 });
    api.fleets.updateGroup.mockResolvedValue(assigned as never);
    const client = await connect(readySession(api));
    const result = await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG, group_id: GROUP, version: 2 });
    expect(result.structured).toEqual({ group: assigned, versionNumber: 2 });
    expect(api.fleets.updateGroup).toHaveBeenCalledWith(FLEET, GROUP, { configurationId: CONFIG, versionNumber: 2 });
    expect(api.fleets.listGroups).not.toHaveBeenCalled();
    expect(api.configurations.get).not.toHaveBeenCalled();
  });

  it("refuses an assign without group_id or version, and a create without version, before any call", async () => {
    const api = fakeApi();
    const client = await connect(readySession(api));
    expect((await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG, version: 2 })).isError).toBe(true);
    expect((await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG, group_id: GROUP })).isError).toBe(true);
    expect((await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "x" })).isError).toBe(true);
    expect(api.fleets.updateGroup).not.toHaveBeenCalled();
    expect(api.fleets.createGroup).not.toHaveBeenCalled();
  });
});
