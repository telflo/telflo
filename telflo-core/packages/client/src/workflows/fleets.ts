import type { ReplyOf, TelfloApi } from "../api/telflo-api.js";
import { AmbiguousGroup, NoGroupServes, NothingPublished } from "./errors.js";

/*
 * The fleets' workflows, the CLI's former `telflo deploy` split in two: a new
 * group serving a configuration's version (`createGroup`, `group create`),
 * or an existing group's assignment changed (`assignVersion`, `group
 * assign`). Each sends the version given, else the configuration's highest
 * published one, and names its choices in its result. A group's name is
 * configuration text: it is in results only, never an error's message.
 */

/** A collector group, as the API answers it. */
export type CollectorGroup = ReplyOf<"getCollectorGroup">;

/** A Kubernetes group's role (a new group's only: it's fixed once made). */
export type KubernetesRole = NonNullable<CollectorGroup["role"]>;

/** Which version a group was sent: the one given, or the highest published. */
export type PublishedVersionChoice = "given" | "latestPublished";

/** Which group `assignVersion` changed: the one given, the one serving the configuration, or the fleet's free Default group. */
export type GroupChoice = "given" | "serving" | "default";

/** A Kubernetes group's settings, sent only when given. */
interface GroupSettings {
  replicas?: number | undefined;
  namespace?: string | undefined;
}

export interface CreateGroupInput extends GroupSettings {
  fleetId: string;
  name: string;
  configurationId: string;
  /** Left out, the highest published. */
  version?: number | undefined;
  role?: KubernetesRole | undefined;
}

export interface CreatedGroup {
  group: CollectorGroup;
  versionNumber: number;
  chosen: PublishedVersionChoice;
}

export interface AssignVersionInput extends GroupSettings {
  fleetId: string;
  /** Left out, the group serving the configuration, else the fleet's Default group when it serves nothing. */
  groupId?: string | undefined;
  configurationId: string;
  /** Left out, the highest published. */
  version?: number | undefined;
}

export interface AssignedVersion extends CreatedGroup {
  groupChosen: GroupChoice;
}

/** The version to send: the one given, or the configuration's highest published (NothingPublished when none is). */
async function publishedVersion(
  api: Pick<TelfloApi, "configurations">,
  configurationId: string,
  version: number | undefined,
): Promise<{ versionNumber: number; chosen: PublishedVersionChoice }> {
  if (version !== undefined) return { versionNumber: version, chosen: "given" };
  const { latestPublishedVersionNumber } = await api.configurations.get(configurationId);
  if (latestPublishedVersionNumber === null) throw new NothingPublished(configurationId);
  return { versionNumber: latestPublishedVersionNumber, chosen: "latestPublished" };
}

/** The settings given, and only those. */
function settingsOf({ replicas, namespace }: GroupSettings): { replicas?: number; namespace?: string } {
  return { ...(replicas !== undefined && { replicas }), ...(namespace !== undefined && { namespace }) };
}

/** Two ids alike: ids are UUIDs, which a person may type in either case. */
const sameId = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/**
 * The group `assignVersion` changes when none is named, as `deploy` chose it
 * (row 5.9): the one group serving the configuration; serving none, the
 * fleet's Default group when it serves nothing (a new fleet's first
 * assignment). Several serving is AmbiguousGroup; none and no free Default
 * group, NoGroupServes.
 */
export function pickGroup(
  groups: readonly Pick<CollectorGroup, "id" | "isDefault" | "configurationId" | "assignedPublishedVersionId">[],
  fleetId: string,
  configurationId: string,
): { groupId: string; groupChosen: Exclude<GroupChoice, "given"> } {
  const serving = groups.filter((group) => group.configurationId !== null && sameId(group.configurationId, configurationId));
  if (serving.length > 1) throw new AmbiguousGroup(fleetId, serving.map((group) => group.id));
  const [only] = serving;
  if (only !== undefined) return { groupId: only.id, groupChosen: "serving" };
  const freeDefault = groups.find((group) => group.isDefault && group.configurationId === null && group.assignedPublishedVersionId === null);
  if (freeDefault !== undefined) return { groupId: freeDefault.id, groupChosen: "default" };
  throw new NoGroupServes(fleetId);
}

/** A new group of the fleet, serving the configuration's version (the given one, else its highest published). */
export async function createGroup(api: Pick<TelfloApi, "configurations" | "fleets">, input: CreateGroupInput): Promise<CreatedGroup> {
  const { fleetId, name, configurationId, role } = input;
  const { versionNumber, chosen } = await publishedVersion(api, configurationId, input.version);
  const group = await api.fleets.createGroup(fleetId, {
    name,
    configurationId,
    versionNumber,
    ...settingsOf(input),
    ...(role !== undefined && { role }),
  });
  return { group, versionNumber, chosen };
}

/**
 * A group of the fleet assigned the configuration's version: the group
 * named, or picked as `pickGroup` does (one list of the fleet's groups); the
 * version given, or the highest published. A group's role is fixed, so none
 * is sent.
 */
export async function assignVersion(
  api: Pick<TelfloApi, "configurations" | "fleets">,
  input: AssignVersionInput,
): Promise<AssignedVersion> {
  const { fleetId, configurationId } = input;
  const { versionNumber, chosen } = await publishedVersion(api, configurationId, input.version);
  const target =
    input.groupId === undefined
      ? pickGroup((await api.fleets.listGroups(fleetId)).items, fleetId, configurationId)
      : { groupId: input.groupId, groupChosen: "given" as const };
  const group = await api.fleets.updateGroup(fleetId, target.groupId, { configurationId, versionNumber, ...settingsOf(input) });
  return { group, versionNumber, chosen, groupChosen: target.groupChosen };
}
