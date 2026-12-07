import { describe, expect, it, vi } from "vitest";
import { TelfloApiError, TelfloArgumentError } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import { ASSIGN_NEEDS_GROUP_MESSAGE, GROUP_NEEDS_VERSION_MESSAGE, type AssignVersionInput, type CreateGroupInput } from "./fleets.js";
import { createWorkflows } from "./workflows.js";

/*
 * The fleets' workflows over a mock TelfloApi (the phase 5 and phase 13
 * tables' rows, tagged): each sends the group and the version named, in
 * one call, and nothing is picked for the caller.
 */

const FLEET = "5b0f6a51-7c55-4e44-9a0c-1f2d3e4f5a6b";
const CONFIG = "1d6f1c7e-2b9a-4a35-9c55-0e3f6f8f2a11";
const G1 = "aaaaaaaa-1111-4111-8111-111111111111";
const G2 = "bbbbbbbb-2222-4222-8222-222222222222";

const groupOf = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  fleetId: FLEET,
  name: `group ${id.slice(0, 4)}`,
  isDefault: false,
  role: null,
  namespace: null,
  replicas: null,
  assignedPublishedVersionId: "cccccccc-3333-4333-8333-333333333333",
  configurationId: CONFIG,
  versionNumber: 1,
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
  ...overrides,
});

/** The operations the workflows may call, each a mock; anything else is absent, so a stray call (a configuration read, a group list) fails. */
function mockApi() {
  const fleets = {
    createGroup: vi.fn(async (_fleetId: string, body: Record<string, unknown>) => groupOf(G2, body)),
    updateGroup: vi.fn(async (_fleetId: string, groupId: string, body: Record<string, unknown>) => groupOf(groupId, body)),
  };
  const api = { fleets } as unknown as TelfloApi;
  return { fleets, workflows: createWorkflows({ api }) };
}

describe("assignVersion", () => {
  it("[13.1] [5.10] one PATCH of the named group: the named version, with the settings given", async () => {
    const { workflows, fleets } = mockApi();
    const result = await workflows.assignVersion({ fleetId: FLEET, groupId: G1, configurationId: CONFIG, version: 2, replicas: 3, namespace: "otel" });
    expect(fleets.updateGroup).toHaveBeenCalledWith(FLEET, G1, { configurationId: CONFIG, versionNumber: 2, replicas: 3, namespace: "otel" });
    expect(fleets.updateGroup).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ group: groupOf(G1, { configurationId: CONFIG, versionNumber: 2, replicas: 3, namespace: "otel" }), versionNumber: 2 });
  });

  it("[13.1] no group or no version is a TelfloArgumentError before any call", async () => {
    const cases: Array<[Partial<AssignVersionInput>, string]> = [
      [{ version: 2 }, ASSIGN_NEEDS_GROUP_MESSAGE],
      [{ groupId: G1 }, GROUP_NEEDS_VERSION_MESSAGE],
    ];
    for (const [fields, message] of cases) {
      const { workflows, fleets } = mockApi();
      const input = { fleetId: FLEET, configurationId: CONFIG, ...fields } as AssignVersionInput;
      await expect(workflows.assignVersion(input)).rejects.toThrow(new TelfloArgumentError(message));
      expect(fleets.updateGroup).not.toHaveBeenCalled();
    }
  });

  it("[5.12] sends no role: a group's role is fixed once made", async () => {
    const { workflows, fleets } = mockApi();
    await workflows.assignVersion({ fleetId: FLEET, groupId: G1, configurationId: CONFIG, version: 1, ...({ role: "gateway" } as object) });
    expect(fleets.updateGroup.mock.calls[0]![2]).not.toHaveProperty("role");
  });

  it("[5.14] the API's refusal passes through (a draft version: 422)", async () => {
    const { workflows, fleets } = mockApi();
    const refusal = new TelfloApiError(422, "configuration_version_not_published", "That version isn't published.");
    fleets.updateGroup.mockRejectedValueOnce(refusal);
    await expect(workflows.assignVersion({ fleetId: FLEET, groupId: G1, configurationId: CONFIG, version: 2 })).rejects.toBe(refusal);
  });
});

describe("createGroup", () => {
  it("[13.1] [5.7] [5.10] [5.12] one POST: the named version, the name, and the settings and role given", async () => {
    const { workflows, fleets } = mockApi();
    const result = await workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, version: 3, replicas: 2, namespace: "otel", role: "gateway" });
    expect(fleets.createGroup).toHaveBeenCalledWith(FLEET, {
      name: "gw",
      configurationId: CONFIG,
      versionNumber: 3,
      replicas: 2,
      namespace: "otel",
      role: "gateway",
    });
    expect(result).toMatchObject({ versionNumber: 3, group: { id: G2 } });
  });

  it("[5.7] only the fields given are sent", async () => {
    const { workflows, fleets } = mockApi();
    await workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, version: 3 });
    expect(fleets.createGroup).toHaveBeenCalledWith(FLEET, { name: "gw", configurationId: CONFIG, versionNumber: 3 });
  });

  it("[13.1] no version is a TelfloArgumentError, nothing created", async () => {
    const { workflows, fleets } = mockApi();
    const input = { fleetId: FLEET, name: "gw", configurationId: CONFIG } as CreateGroupInput;
    await expect(workflows.createGroup(input)).rejects.toThrow(new TelfloArgumentError(GROUP_NEEDS_VERSION_MESSAGE));
    expect(fleets.createGroup).not.toHaveBeenCalled();
  });

  it("[5.12] [5.14] role node is sent as given: the API's 400 passes through", async () => {
    const { workflows, fleets } = mockApi();
    const refusal = new TelfloApiError(400, "invalid_request", "Invalid request.");
    fleets.createGroup.mockRejectedValueOnce(refusal);
    await expect(workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, version: 1, role: "node" })).rejects.toBe(refusal);
  });
});
