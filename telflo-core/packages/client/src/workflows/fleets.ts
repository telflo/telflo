import { TelfloArgumentError } from "../api/errors.js";
import type { ReplyOf, TelfloApi } from "../api/telflo-api.js";

/*
 * The fleets' workflows, the CLI's former `telflo deploy` split in two: a new
 * group serving a configuration's version (`createGroup`, `group create`),
 * or an existing group's assignment changed (`assignVersion`, `group
 * assign`). Each changes what collectors run, so the caller names the
 * version, and `assignVersion` the group (13.1): nothing is picked for it,
 * and a caller without them is refused before any call. A version that
 * isn't published is the API's refusal. A group's name is configuration
 * text: it is in results only, never an error's message.
 */

/** A collector group, as the API answers it. */
export type CollectorGroup = ReplyOf<"getCollectorGroup">;

/** A Kubernetes group's role (a new group's only: it's fixed once made). */
export type KubernetesRole = NonNullable<CollectorGroup["role"]>;

/** A Kubernetes group's settings, sent only when given. */
interface GroupSettings {
  replicas?: number | undefined;
  namespace?: string | undefined;
}

export interface CreateGroupInput extends GroupSettings {
  fleetId: string;
  name: string;
  configurationId: string;
  /** A published version's number. */
  version: number;
  role?: KubernetesRole | undefined;
}

export interface AssignVersionInput extends GroupSettings {
  fleetId: string;
  groupId: string;
  configurationId: string;
  /** A published version's number. */
  version: number;
}

/** A group and the version it now serves. */
export interface GroupVersion {
  group: CollectorGroup;
  versionNumber: number;
}

export const GROUP_NEEDS_VERSION_MESSAGE = "A group is sent the version named: give the published version's number.";
export const ASSIGN_NEEDS_GROUP_MESSAGE = "A version is assigned to the group named: give the group's id.";

/** The settings given, and only those. */
function settingsOf({ replicas, namespace }: GroupSettings): { replicas?: number; namespace?: string } {
  return { ...(replicas !== undefined && { replicas }), ...(namespace !== undefined && { namespace }) };
}

/** A caller the types didn't hold (a tool's own arguments): refused before any call. */
function requireNamed(value: unknown, message: string): void {
  if (value === undefined || value === null) throw new TelfloArgumentError(message);
}

/** A new group of the fleet, serving the configuration's named version: one POST. */
export async function createGroup(api: Pick<TelfloApi, "fleets">, input: CreateGroupInput): Promise<GroupVersion> {
  requireNamed(input.version, GROUP_NEEDS_VERSION_MESSAGE);
  const { fleetId, name, configurationId, role, version } = input;
  const group = await api.fleets.createGroup(fleetId, {
    name,
    configurationId,
    versionNumber: version,
    ...settingsOf(input),
    ...(role !== undefined && { role }),
  });
  return { group, versionNumber: version };
}

/** The named group of the fleet assigned the configuration's named version: one PATCH. A group's role is fixed, so none is sent. */
export async function assignVersion(api: Pick<TelfloApi, "fleets">, input: AssignVersionInput): Promise<GroupVersion> {
  requireNamed(input.groupId, ASSIGN_NEEDS_GROUP_MESSAGE);
  requireNamed(input.version, GROUP_NEEDS_VERSION_MESSAGE);
  const { fleetId, groupId, configurationId, version } = input;
  const group = await api.fleets.updateGroup(fleetId, groupId, { configurationId, versionNumber: version, ...settingsOf(input) });
  return { group, versionNumber: version };
}
