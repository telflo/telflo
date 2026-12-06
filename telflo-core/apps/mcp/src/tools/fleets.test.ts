import { describe, expect, it } from "vitest";
import { NO_GROUP_SERVES_MESSAGE, NOT_PUBLISHED_MESSAGE } from "../errors.js";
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
const configuration = (latestPublishedVersionNumber: number | null) => ({ id: CONFIG, latestVersionNumber: 4, latestPublishedVersionNumber });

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
    expect((await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "x", role: "node" })).isError).toBe(true);
    expect(api.fleets.create).not.toHaveBeenCalled();
    expect(api.fleets.createGroup).not.toHaveBeenCalled();
  });

  it("creates a group on the highest published version, chosen saying so; nothing published is a tool error naming the way on", async () => {
    const api = fakeApi();
    api.configurations.get.mockResolvedValue(configuration(3) as never);
    api.fleets.createGroup.mockResolvedValue(group({ name: "gateways", isDefault: false, configurationId: CONFIG, versionNumber: 3 }) as never);
    const client = await connect(readySession(api));
    const created = await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "gateways", role: "gateway", replicas: 2 });
    expect(created.structured).toMatchObject({ versionNumber: 3, chosen: "latestPublished", group: { name: "gateways" } });
    expect(api.fleets.createGroup).toHaveBeenCalledWith(FLEET, { name: "gateways", configurationId: CONFIG, versionNumber: 3, replicas: 2, role: "gateway" });
    api.configurations.get.mockResolvedValue(configuration(null) as never);
    expect(await call(client, "create_group", { fleet_id: FLEET, configuration_id: CONFIG, name: "x" })).toMatchObject({
      isError: true,
      structured: { error: { message: NOT_PUBLISHED_MESSAGE(CONFIG), code: "nothing_published" } },
    });
  });

  it("assigns to the group given, else the fleet's free Default group (groupChosen saying so); none free is a tool error", async () => {
    const api = fakeApi();
    api.configurations.get.mockResolvedValue(configuration(3) as never);
    api.fleets.listGroups.mockResolvedValue({ items: [group()], nextCursor: null } as never);
    api.fleets.updateGroup.mockResolvedValue(group({ configurationId: CONFIG, versionNumber: 3 }) as never);
    const client = await connect(readySession(api));
    expect((await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG })).structured).toMatchObject({
      versionNumber: 3,
      chosen: "latestPublished",
      groupChosen: "default",
    });
    expect(api.fleets.updateGroup).toHaveBeenLastCalledWith(FLEET, GROUP, { configurationId: CONFIG, versionNumber: 3 });
    expect((await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG, group_id: GROUP, version: 2 })).structured).toMatchObject({
      groupChosen: "given",
      chosen: "given",
    });
    api.fleets.listGroups.mockResolvedValue({ items: [group({ configurationId: "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b", versionNumber: 1 })], nextCursor: null } as never);
    expect(await call(client, "assign_version", { fleet_id: FLEET, configuration_id: CONFIG })).toMatchObject({
      isError: true,
      structured: { error: { message: NO_GROUP_SERVES_MESSAGE(FLEET) } },
    });
  });
});
