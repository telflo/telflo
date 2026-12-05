import { describe, expect, it, vi } from "vitest";
import { TelfloApiError } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import { AmbiguousGroup, NoGroupServes, NothingPublished } from "./errors.js";
import { pickGroup } from "./fleets.js";
import { createWorkflows } from "./workflows.js";

/*
 * The fleets' workflows over a mock TelfloApi (the phase 5 table's rows,
 * tagged), and the group picking the old CLI's `resolveDeployTarget` did
 * (its tests, ported where the behavior stays).
 */

const FLEET = "5b0f6a51-7c55-4e44-9a0c-1f2d3e4f5a6b";
const CONFIG = "1d6f1c7e-2b9a-4a35-9c55-0e3f6f8f2a11";
const OTHER_CONFIG = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
const G1 = "aaaaaaaa-1111-4111-8111-111111111111";
const G2 = "bbbbbbbb-2222-4222-8222-222222222222";

const groupOf = (id: string, configurationId: string | null, overrides: Record<string, unknown> = {}) => ({
  id,
  fleetId: FLEET,
  name: `group ${id.slice(0, 4)}`,
  isDefault: false,
  role: null,
  namespace: null,
  replicas: null,
  assignedPublishedVersionId: configurationId === null ? null : "cccccccc-3333-4333-8333-333333333333",
  configurationId,
  versionNumber: configurationId === null ? null : 1,
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:00:00.000Z",
  ...overrides,
});

const freeDefault = (id = G1) => groupOf(id, null, { isDefault: true, name: "Default" });

/** The operations the workflows call, each a mock; anything else is absent, so a stray call fails. */
function mockApi(groups: ReturnType<typeof groupOf>[] = [], latestPublishedVersionNumber: number | null = 7) {
  const configurations = { get: vi.fn().mockResolvedValue({ id: CONFIG, latestVersionNumber: 9, latestPublishedVersionNumber }) };
  const fleets = {
    listGroups: vi.fn().mockResolvedValue({ items: groups, nextCursor: null }),
    createGroup: vi.fn(async (_fleetId: string, body: Record<string, unknown>) => groupOf(G2, CONFIG, body)),
    updateGroup: vi.fn(async (_fleetId: string, groupId: string, body: Record<string, unknown>) => groupOf(groupId, CONFIG, body)),
  };
  const api = { configurations, fleets } as unknown as TelfloApi;
  return { configurations, fleets, workflows: createWorkflows({ api }) };
}

describe("pickGroup [5.9]", () => {
  it("the one group serving the configuration, its id compared ignoring case", () => {
    expect(pickGroup([groupOf(G1, OTHER_CONFIG), groupOf(G2, CONFIG.toUpperCase())], FLEET, CONFIG)).toEqual({ groupId: G2, groupChosen: "serving" });
  });

  it("a group serving it wins over the free Default group", () => {
    expect(pickGroup([freeDefault(), groupOf(G2, CONFIG)], FLEET, CONFIG)).toEqual({ groupId: G2, groupChosen: "serving" });
  });

  it("none serving it: the fleet's Default group when it serves nothing (a new fleet's first assignment)", () => {
    expect(pickGroup([freeDefault(), groupOf(G2, OTHER_CONFIG)], FLEET, CONFIG)).toEqual({ groupId: G1, groupChosen: "default" });
  });

  it("a Default group serving something, or another unassigned group, is never taken: NoGroupServes", () => {
    for (const groups of [
      [freeDefault()].map((group) => ({ ...group, configurationId: OTHER_CONFIG })),
      [{ ...freeDefault(), assignedPublishedVersionId: G2 }],
      [groupOf(G1, null)],
      [],
    ]) {
      const failure = (() => {
        try {
          return pickGroup(groups, FLEET, CONFIG);
        } catch (error) {
          return error;
        }
      })();
      expect(failure).toBeInstanceOf(NoGroupServes);
      expect(failure).toMatchObject({ fleetId: FLEET });
    }
  });

  it("several serving it: AmbiguousGroup with their ids, never their names", () => {
    const failure = (() => {
      try {
        return pickGroup([groupOf(G1, CONFIG), groupOf(G2, CONFIG)], FLEET, CONFIG);
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toBeInstanceOf(AmbiguousGroup);
    expect(failure).toMatchObject({ fleetId: FLEET, groupIds: [G1, G2] });
    expect((failure as Error).message).not.toContain("group ");
    expect((failure as Error).message).toBe(`Several groups of fleet ${FLEET} serve this configuration: name one.`);
  });
});

describe("assignVersion", () => {
  it("[5.8] [5.9] [5.10] without a group or version: the highest published, the group serving it, with the settings given", async () => {
    const { workflows, configurations, fleets } = mockApi([freeDefault(), groupOf(G2, CONFIG)]);
    const result = await workflows.assignVersion({ fleetId: FLEET, configurationId: CONFIG, replicas: 3, namespace: "otel" });
    expect(configurations.get).toHaveBeenCalledWith(CONFIG);
    expect(fleets.listGroups).toHaveBeenCalledWith(FLEET);
    expect(fleets.updateGroup).toHaveBeenCalledWith(FLEET, G2, { configurationId: CONFIG, versionNumber: 7, replicas: 3, namespace: "otel" });
    expect(result).toMatchObject({ versionNumber: 7, chosen: "latestPublished", groupChosen: "serving", group: { id: G2 } });
  });

  it("[5.8] a version given skips the configuration's read; a group given skips the list", async () => {
    const { workflows, configurations, fleets } = mockApi();
    const result = await workflows.assignVersion({ fleetId: FLEET, groupId: G1, configurationId: CONFIG, version: 2 });
    expect(configurations.get).not.toHaveBeenCalled();
    expect(fleets.listGroups).not.toHaveBeenCalled();
    expect(fleets.updateGroup).toHaveBeenCalledWith(FLEET, G1, { configurationId: CONFIG, versionNumber: 2 });
    expect(result).toMatchObject({ versionNumber: 2, chosen: "given", groupChosen: "given" });
  });

  it("[5.9] a new fleet's first assignment goes to its free Default group", async () => {
    const { workflows, fleets } = mockApi([freeDefault()]);
    const result = await workflows.assignVersion({ fleetId: FLEET, configurationId: CONFIG });
    expect(fleets.updateGroup).toHaveBeenCalledWith(FLEET, G1, { configurationId: CONFIG, versionNumber: 7 });
    expect(result.groupChosen).toBe("default");
  });

  it("[5.9] several serving it is AmbiguousGroup, nothing changed", async () => {
    const { workflows, fleets } = mockApi([groupOf(G1, CONFIG), groupOf(G2, CONFIG)]);
    await expect(workflows.assignVersion({ fleetId: FLEET, configurationId: CONFIG })).rejects.toBeInstanceOf(AmbiguousGroup);
    expect(fleets.updateGroup).not.toHaveBeenCalled();
  });

  it("[5.11] nothing published is NothingPublished, before the groups are read", async () => {
    const { workflows, fleets } = mockApi([freeDefault()], null);
    const failure = await workflows.assignVersion({ fleetId: FLEET, configurationId: CONFIG }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NothingPublished);
    expect(failure).toMatchObject({ configurationId: CONFIG, message: `Configuration ${CONFIG} has no published version.` });
    expect(fleets.listGroups).not.toHaveBeenCalled();
    expect(fleets.updateGroup).not.toHaveBeenCalled();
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
  it("[5.7] [5.10] [5.12] the highest published, with the name, the settings and the role given", async () => {
    const { workflows, fleets } = mockApi();
    const result = await workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, replicas: 2, namespace: "otel", role: "gateway" });
    expect(fleets.createGroup).toHaveBeenCalledWith(FLEET, {
      name: "gw",
      configurationId: CONFIG,
      versionNumber: 7,
      replicas: 2,
      namespace: "otel",
      role: "gateway",
    });
    expect(fleets.listGroups).not.toHaveBeenCalled();
    expect(result).toMatchObject({ versionNumber: 7, chosen: "latestPublished", group: { id: G2 } });
  });

  it("[5.7] a version given: no configuration read, and only the fields given are sent", async () => {
    const { workflows, configurations, fleets } = mockApi();
    const result = await workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, version: 3 });
    expect(configurations.get).not.toHaveBeenCalled();
    expect(fleets.createGroup).toHaveBeenCalledWith(FLEET, { name: "gw", configurationId: CONFIG, versionNumber: 3 });
    expect(result.chosen).toBe("given");
  });

  it("[5.11] nothing published is NothingPublished, nothing created", async () => {
    const { workflows, fleets } = mockApi([], null);
    await expect(workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG })).rejects.toBeInstanceOf(NothingPublished);
    expect(fleets.createGroup).not.toHaveBeenCalled();
  });

  it("[5.12] [5.14] role node is sent as given: the API's 400 passes through", async () => {
    const { workflows, fleets } = mockApi();
    const refusal = new TelfloApiError(400, "invalid_request", "Invalid request.");
    fleets.createGroup.mockRejectedValueOnce(refusal);
    await expect(workflows.createGroup({ fleetId: FLEET, name: "gw", configurationId: CONFIG, version: 1, role: "node" })).rejects.toBe(refusal);
  });
});
