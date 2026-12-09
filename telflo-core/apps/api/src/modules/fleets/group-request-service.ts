import type {
  CollectorGroup,
  FleetType,
  PublicCreateCollectorGroupRequest,
  PublicUpdateCollectorGroupRequest,
  UpdateCollectorGroupRequest,
} from "@telflo/contracts";
import type { IConfigurationService } from "../configurations/service.js";
import type { Actor } from "../organizations/service.js";
import {
  fieldRefused,
  kubernetesAnnotationsForCreate,
  kubernetesAnnotationsMerged,
  refuseKubernetesFields,
} from "./kubernetes-group-settings.js";
import type { IFleetsService } from "./service.js";

/*
 * A collector group created or changed from a request that names its
 * assignment by configuration and version number, and a Kubernetes group's
 * settings as fields (the public `/fleets/{id}/groups` routes). The browser
 * names a version by id and sends annotations, straight to the fleets
 * service.
 *
 * A version number becomes its id through `versionIdOf`, which only a
 * configuration the caller can see answers. The fleet's type decides the
 * settings: a server fleet's group refuses them (400 at the first one), a
 * Kubernetes group's are mapped to its annotations
 * (kubernetes-group-settings.ts). The fleets service then checks and writes
 * the group as it does any other.
 */

export interface GroupRequestServiceDependencies {
  fleets: Pick<IFleetsService, "get" | "getGroup" | "createGroup" | "updateGroup">;
  configurations: Pick<IConfigurationService, "versionIdOf">;
}

/** The group, and its fleet's type, which gives its role. */
export interface GroupOnFleet {
  group: CollectorGroup;
  fleetType: FleetType;
}

export interface IGroupRequestService {
  /**
   * A group assigned a version of a configuration the caller can see: the
   * fleets service refuses a draft (422 `configuration_version_not_published`)
   * and a taken name (409 `collector_group_name_taken`), and checks a
   * Kubernetes group's name.
   */
  create(actor: Actor, organizationId: string, fleetId: string, request: PublicCreateCollectorGroupRequest): Promise<GroupOnFleet>;
  /**
   * A merge: a configuration and a number reassign; a number alone moves to
   * another version of the configuration assigned (400 at `configurationId`
   * when none is); `configurationId: null` clears; a Kubernetes group's
   * namespace and a gateway's replicas merged into its settings. The
   * contract refuses a configuration without a number.
   */
  update(
    actor: Actor,
    organizationId: string,
    fleetId: string,
    groupId: string,
    request: PublicUpdateCollectorGroupRequest,
  ): Promise<GroupOnFleet>;
}

export function createGroupRequestService(deps: GroupRequestServiceDependencies): IGroupRequestService {
  const { fleets, configurations } = deps;

  return {
    async create(actor, organizationId, fleetId, request) {
      const { name, configurationId, versionNumber, role, namespace, replicas } = request;
      const fleet = await fleets.get(actor, organizationId, fleetId);
      let annotations: Record<string, unknown> | null | undefined;
      if (fleet.type === "kubernetes-supervisor") annotations = kubernetesAnnotationsForCreate(name, { role, namespace, replicas });
      else refuseKubernetesFields({ role, namespace, replicas });
      const assignedVersionId = await configurations.versionIdOf(actor, organizationId, configurationId, versionNumber);
      const group = await fleets.createGroup(actor, organizationId, fleet.id, {
        name,
        assignedVersionId,
        ...(annotations === undefined ? {} : { annotations }),
      });
      return { group, fleetType: fleet.type };
    },

    async update(actor, organizationId, fleetId, groupId, request) {
      const { name, configurationId, versionNumber, namespace, replicas } = request;
      const fleet = await fleets.get(actor, organizationId, fleetId);
      const settingsChange = namespace !== undefined || replicas !== undefined;
      if (settingsChange && fleet.type !== "kubernetes-supervisor") refuseKubernetesFields({ namespace, replicas });
      // The group as it is: a number alone keeps its configuration, and settings merge into its own.
      const current =
        settingsChange || (configurationId === undefined && versionNumber !== undefined)
          ? await fleets.getGroup(actor, organizationId, fleet.id, groupId)
          : undefined;
      const changes: UpdateCollectorGroupRequest = {};
      if (name !== undefined) changes.name = name;
      if (configurationId === null) changes.assignedVersionId = null;
      else if (configurationId !== undefined) {
        changes.assignedVersionId = await configurations.versionIdOf(actor, organizationId, configurationId, versionNumber as number);
      } else if (versionNumber !== undefined) {
        const assigned = current?.assignedVersion?.configurationId;
        if (assigned === undefined) {
          throw fieldRefused("configurationId", "The group has no configuration assigned: give configurationId with versionNumber.");
        }
        changes.assignedVersionId = await configurations.versionIdOf(actor, organizationId, assigned, versionNumber);
      }
      if (settingsChange && current !== undefined) changes.annotations = kubernetesAnnotationsMerged(current, { namespace, replicas });
      const group = await fleets.updateGroup(actor, organizationId, fleet.id, current?.id ?? groupId, changes);
      return { group, fleetType: fleet.type };
    },
  };
}
