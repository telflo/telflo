import { collectorGroupRole, type CollectorGroup, type FleetType, type PublicCollectorGroup } from "@telflo/contracts";
import { kubernetesSettingsOf } from "../../fleets/kubernetes-group-settings.js";

/*
 * A collector group as the public surface answers it. The settings' rules
 * (a Kubernetes group's role, namespace and replicas, to and from its
 * annotations) are the fleets module's (kubernetes-group-settings.ts). A
 * group's name and namespace are configuration text: replies only, never a
 * log line or an error's words.
 */

/** A group as the public surface answers it, on a fleet of `fleetType`. */
export function toPublicGroup(group: CollectorGroup, fleetType: FleetType): PublicCollectorGroup {
  const role = collectorGroupRole(group, fleetType);
  const settings = role === null ? undefined : kubernetesSettingsOf(group, role);
  return {
    id: group.id,
    fleetId: group.fleetId,
    name: group.name,
    isDefault: group.isDefault,
    role,
    namespace: settings?.namespace ?? null,
    replicas: settings === undefined || role !== "gateway" ? null : (settings.replicas ?? 1),
    assignedPublishedVersionId: group.assignedPublishedVersionId,
    configurationId: group.assignedVersion?.configurationId ?? null,
    versionNumber: group.assignedVersion?.versionNumber ?? null,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}
