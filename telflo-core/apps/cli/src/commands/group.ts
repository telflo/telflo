/*
 * `telflo group list|create|assign --fleet <id>`: a fleet's collector
 * groups, in the UI's words. `list` is one call; `create` and `assign` are
 * the client's createGroup and assignVersion.
 *
 * - Without `--version`, a group is sent the configuration's highest
 *   published version; with nothing published, exit 4 (`output.ts`' words
 *   for NothingPublished).
 * - `assign` without `--group` changes the one group serving the
 *   configuration, else the fleet's Default group when it serves nothing;
 *   several serving, or none and a busy Default group, is a usage error
 *   (exit 2) naming the way on.
 * - A group's role is fixed once made: `--role` is `create`'s only, and
 *   `node` (the Default group's) is refused before any call.
 */

import { InvalidArgumentError, Option, type Command } from "commander";
import type { AssignedVersion, CreatedGroup, KubernetesRole, PublishedVersionChoice } from "@telflo/client";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import { KUBERNETES_ROLES } from "../ops/fleets.js";
import { emit, EXIT, ExitError, printTable, terminalText } from "../output.js";

export const NO_GROUPS_MESSAGE = "No groups in this fleet.";
export const NODE_ROLE_ON_CREATE_MESSAGE = (fleetId: string): string =>
  "A new group can't take --role node: on a Kubernetes fleet only the Default group has the node role, and a " +
  `server fleet's groups take no role. To change the Default group, use telflo group assign --group <id> (telflo group list --fleet ${fleetId} lists them).`;

/** A positive whole number (`--version`, `--replicas`): anything else is commander's usage error (exit 2). */
export function positiveInteger(value: string): number {
  const number = /^\d{1,9}$/.test(value) ? Number(value) : 0;
  if (number < 1) throw new InvalidArgumentError("Use a whole number of at least 1.");
  return number;
}

interface GroupSettings {
  replicas?: number | undefined;
  namespace?: string | undefined;
}

export interface GroupCreateOptions extends GroupSettings {
  fleet: string;
  config: string;
  name: string;
  version?: number | undefined;
  role?: KubernetesRole | undefined;
}

export interface GroupAssignOptions extends GroupSettings {
  fleet: string;
  config: string;
  group?: string | undefined;
  version?: number | undefined;
}

/** How the version was chosen, in a few words after its number. */
function versionWords(versionNumber: number, chosen: PublishedVersionChoice): string {
  return chosen === "latestPublished" ? `v${versionNumber} (the highest published)` : `v${versionNumber}`;
}

/** `telflo group list --fleet <id>`: the fleet's groups, the Default group first. */
export async function groupList(fleet: string): Promise<void> {
  const fleetId = requireId(fleet, "fleet");
  const groups = (await requireClient().api.fleets.listGroups(fleetId)).items;
  emit(groups, () =>
    groups.length === 0
      ? NO_GROUPS_MESSAGE
      : printTable(groups, ["id", "name", "isDefault", "configurationId", "versionNumber", "replicas", "namespace", "role"]),
  );
}

/** `telflo group create`: a new group serving the configuration's version. */
export async function groupCreate(options: GroupCreateOptions): Promise<void> {
  // The usage checks (malformed ids, the node role) are exit 2 before the login is read.
  const fleetId = requireId(options.fleet, "fleet");
  const configurationId = requireId(options.config, "configuration");
  if (options.role === "node") throw new ExitError(NODE_ROLE_ON_CREATE_MESSAGE(fleetId), EXIT.USAGE);
  const created: CreatedGroup = await requireClient().workflows.createGroup({
    fleetId,
    configurationId,
    name: options.name,
    version: options.version,
    replicas: options.replicas,
    namespace: options.namespace,
    role: options.role,
  });
  emit(created, () => terminalText(`Created group ${created.group.id} serving ${versionWords(created.versionNumber, created.chosen)}.`));
}

/** The group `assign` changed, in a few words, when the CLI chose it. */
const GROUP_CHOSEN_WORDS: Readonly<Record<AssignedVersion["groupChosen"], string>> = {
  given: "",
  serving: " (the group serving this configuration)",
  default: " (the fleet's Default group)",
};

/** `telflo group assign`: a group sent the configuration's version. */
export async function groupAssign(options: GroupAssignOptions): Promise<void> {
  const fleetId = requireId(options.fleet, "fleet");
  const configurationId = requireId(options.config, "configuration");
  const groupId = options.group === undefined ? undefined : requireId(options.group, "group");
  const assigned = await requireClient().workflows.assignVersion({
    fleetId,
    groupId,
    configurationId,
    version: options.version,
    replicas: options.replicas,
    namespace: options.namespace,
  });
  emit(assigned, () =>
    terminalText(
      `Group ${assigned.group.id}${GROUP_CHOSEN_WORDS[assigned.groupChosen]} now serves ${versionWords(assigned.versionNumber, assigned.chosen)}.`,
    ),
  );
}

export function registerGroupCommands(program: Command): void {
  const group = program.command("group").description("List, create and assign a version to a fleet's collector groups");

  group
    .command("list")
    .description("List a fleet's collector groups")
    .requiredOption("--fleet <id>", "the fleet's id (telflo fleet list)")
    .action((options: { fleet: string }) => groupList(options.fleet));

  group
    .command("create")
    .description("Create a collector group serving a configuration's version")
    .requiredOption("--fleet <id>", "the fleet's id (telflo fleet list)")
    .requiredOption("--config <id>", "the configuration's id")
    .requiredOption("--name <name>", "the new group's name")
    .option("--version <n>", "the version's number (default: the highest published)", positiveInteger)
    .option("--replicas <n>", "a gateway's replicas (kubernetes-supervisor fleets)", positiveInteger)
    .option("--namespace <namespace>", "a Kubernetes group's namespace")
    .addOption(new Option("--role <role>", "a Kubernetes group's role (cluster or gateway)").choices(KUBERNETES_ROLES))
    .action((options: GroupCreateOptions) => groupCreate(options));

  group
    .command("assign")
    .description("Send a configuration's version to a group: the one named, else the one serving it, else the fleet's free Default group")
    .requiredOption("--fleet <id>", "the fleet's id (telflo fleet list)")
    .requiredOption("--config <id>", "the configuration's id")
    .option("--group <id>", "the group (telflo group list --fleet <id>)")
    .option("--version <n>", "the version's number (default: the highest published)", positiveInteger)
    .option("--replicas <n>", "a gateway's replicas (kubernetes-supervisor fleets)", positiveInteger)
    .option("--namespace <namespace>", "a Kubernetes group's namespace")
    .action((options: GroupAssignOptions) => groupAssign(options));
}
