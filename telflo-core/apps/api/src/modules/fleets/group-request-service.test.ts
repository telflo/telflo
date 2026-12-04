import { randomUUID } from "node:crypto";
import {
  annotationsWithKubernetes,
  KUBERNETES_DEFAULT_NAMESPACE,
  type CollectorGroup,
  type FleetDetail,
  type FleetType,
} from "@telflo/contracts";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../errors.js";
import type { Actor } from "../organizations/service.js";
import { createGroupRequestService, type GroupRequestServiceDependencies } from "./group-request-service.js";

/*
 * The group request service against mocked fleets and configurations
 * services: what it asks of each, in order, and the refusals it makes
 * itself. The fleets service's own checks and writes are its integration
 * tests' (routes.integration.test.ts, and the public API's
 * fleets.integration.test.ts end to end).
 */

const ORGANIZATION_ID = randomUUID();
const FLEET_ID = randomUUID();
const GROUP_ID = randomUUID();
const CONFIGURATION_ID = randomUUID();
const VERSION_ID = randomUUID();

const actor = {
  context: { userId: randomUUID(), organizationId: ORGANIZATION_ID, role: "member" },
  email: "member@example.com",
} as unknown as Actor;

function fleetOf(type: FleetType): FleetDetail {
  return { id: FLEET_ID, type } as unknown as FleetDetail;
}

function groupOf(overrides: Partial<CollectorGroup> = {}): CollectorGroup {
  return {
    id: GROUP_ID,
    fleetId: FLEET_ID,
    name: "gateways",
    isDefault: false,
    annotations: null,
    assignedPublishedVersionId: null,
    assignedVersion: null,
    variableGroupId: null,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

function mocks(type: FleetType, current: CollectorGroup = groupOf()) {
  const fleets = {
    get: vi.fn(async () => fleetOf(type)),
    getGroup: vi.fn(async () => current),
    createGroup: vi.fn(async () => groupOf()),
    updateGroup: vi.fn(async () => groupOf()),
  } satisfies GroupRequestServiceDependencies["fleets"];
  const configurations = {
    versionIdOf: vi.fn(async () => VERSION_ID),
  } satisfies GroupRequestServiceDependencies["configurations"];
  return { fleets, configurations, service: createGroupRequestService({ fleets, configurations }) };
}

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe("the group request service", () => {
  describe("create", () => {
    it("resolves the version by number and creates a server fleet's group with no annotations", async () => {
      const { fleets, configurations, service } = mocks("server");

      const answer = await service.create(actor, ORGANIZATION_ID, FLEET_ID, {
        name: "edge",
        configurationId: CONFIGURATION_ID,
        versionNumber: 3,
      });

      expect(configurations.versionIdOf).toHaveBeenCalledWith(actor, ORGANIZATION_ID, CONFIGURATION_ID, 3);
      expect(fleets.createGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, {
        name: "edge",
        assignedVersionId: VERSION_ID,
      });
      expect(answer.fleetType).toBe("server");
    });

    it("refuses a Kubernetes field on a server fleet's group 400 at that field, before the version is read", async () => {
      const { fleets, configurations, service } = mocks("server");

      const error = await refusal(
        service.create(actor, ORGANIZATION_ID, FLEET_ID, {
          name: "edge",
          configurationId: CONFIGURATION_ID,
          versionNumber: 3,
          namespace: "observability",
        }),
      );

      expect(error.statusCode).toBe(400);
      expect(error.details).toEqual([expect.objectContaining({ instancePath: "/namespace" })]);
      expect(configurations.versionIdOf).not.toHaveBeenCalled();
      expect(fleets.createGroup).not.toHaveBeenCalled();
    });

    it("maps a Kubernetes gateway's namespace and replicas to its annotations", async () => {
      const { fleets, service } = mocks("kubernetes-supervisor");

      await service.create(actor, ORGANIZATION_ID, FLEET_ID, {
        name: "gateways",
        configurationId: CONFIGURATION_ID,
        versionNumber: 1,
        namespace: "observability",
        replicas: 3,
      });

      expect(fleets.createGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, {
        name: "gateways",
        assignedVersionId: VERSION_ID,
        annotations: annotationsWithKubernetes(null, { role: "gateway", namespace: "observability", replicas: 3, volumes: [] }),
      });
    });

    it("refuses a role that isn't the name's 400 at role, creating nothing", async () => {
      const { fleets, service } = mocks("kubernetes-supervisor");

      const error = await refusal(
        service.create(actor, ORGANIZATION_ID, FLEET_ID, {
          name: "gateways",
          configurationId: CONFIGURATION_ID,
          versionNumber: 1,
          role: "cluster",
        }),
      );

      expect(error.details).toEqual([expect.objectContaining({ instancePath: "/role" })]);
      expect(fleets.createGroup).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("moves a number alone to that version of the configuration already assigned", async () => {
      const assigned = groupOf({
        assignedVersion: {
          configurationId: CONFIGURATION_ID,
          configurationName: "edge",
          versionId: randomUUID(),
          versionNumber: 1,
          versionLabel: null,
          collectorDistribution: "otelcol-contrib",
          collectorVersion: "0.115.0",
        },
      });
      const { fleets, configurations, service } = mocks("server", assigned);

      await service.update(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, { versionNumber: 2 });

      expect(fleets.getGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID);
      expect(configurations.versionIdOf).toHaveBeenCalledWith(actor, ORGANIZATION_ID, CONFIGURATION_ID, 2);
      expect(fleets.updateGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, {
        assignedVersionId: VERSION_ID,
      });
    });

    it("refuses a number alone on a group with nothing assigned 400 at configurationId", async () => {
      const { fleets, service } = mocks("server");

      const error = await refusal(service.update(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, { versionNumber: 2 }));

      expect(error.details).toEqual([expect.objectContaining({ instancePath: "/configurationId" })]);
      expect(fleets.updateGroup).not.toHaveBeenCalled();
    });

    it("clears the assignment with configurationId null, reading neither the group nor a version", async () => {
      const { fleets, configurations, service } = mocks("server");

      await service.update(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, { configurationId: null });

      expect(fleets.getGroup).not.toHaveBeenCalled();
      expect(configurations.versionIdOf).not.toHaveBeenCalled();
      expect(fleets.updateGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, { assignedVersionId: null });
    });

    it("merges a namespace into a Kubernetes group's settings, null going back to the default", async () => {
      const current = groupOf({
        annotations: annotationsWithKubernetes({ other: 1 }, { role: "gateway", namespace: "observability", replicas: 3, volumes: [] }),
      });
      const { fleets, service } = mocks("kubernetes-supervisor", current);

      await service.update(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, { namespace: null });

      expect(fleets.updateGroup).toHaveBeenCalledWith(actor, ORGANIZATION_ID, FLEET_ID, GROUP_ID, {
        annotations: annotationsWithKubernetes({ other: 1 }, {
          role: "gateway",
          namespace: KUBERNETES_DEFAULT_NAMESPACE,
          replicas: 3,
          volumes: [],
        }),
      });
    });
  });
});
