/*
 * `telflo fleet list|create|install`, in the platform's names (collector
 * groups, `--group`, `--display-name`, the `server` type). Each is one call
 * of the client. A fleet's groups are `telflo group`'s (`group.ts`).
 *
 * `fleet install` prints a SECRET: its command holds the fleet's bearer, or
 * a link's secret whose download answers it. The command goes to stdout
 * only, exactly once, and never into an error; `--json` prints the reply as
 * is (its `command` included) to stdout; the notes go to stderr. So
 * `telflo fleet install … > install.sh` holds exactly what to run.
 */

import { Option, type Command } from "commander";
import type { Client } from "../client.js";
import { requireClient } from "../context.js";
import { requireId } from "@telflo/login";
import {
  createFleetRequestOf,
  FLEET_TOKEN_EXPIRIES,
  FLEET_TYPES,
  INSTALL_ARCHES,
  INSTALL_PLATFORMS,
  installRefusalOf,
  installRequestOf,
  type CreateFleetOptions,
  type FleetInstallOptions,
} from "../ops/fleets.js";
import { emit, isJsonMode, printTable, terminalText, writeErr, writeOut } from "../output.js";

export const NO_FLEETS_MESSAGE = "No fleets.";

/** `telflo fleet list`: every page. */
export async function fleetList(client: Client): Promise<void> {
  const fleets = await client.api.fleets.listAll();
  emit(fleets, () => (fleets.length === 0 ? NO_FLEETS_MESSAGE : printTable(fleets, ["id", "label", "type", "status", "createdAt"])));
}

/**
 * `telflo fleet create`: the fleet's id and its rotate token's id (no bearer:
 * the reply holds none), then the next steps: a new fleet's Default group
 * serves nothing, so assigning it a version comes first (`group list`
 * names its id: the reply doesn't), then the install, which joins it.
 */
export async function fleetCreate(client: Client, options: CreateFleetOptions): Promise<void> {
  const fleet = await client.api.fleets.create(createFleetRequestOf(options));
  const platform = fleet.type === "kubernetes-supervisor" ? "kubernetes" : "docker";
  emit(fleet, () =>
    [
      `Created fleet "${fleet.label}" (${fleet.id}). Connection token id: ${fleet.tokenId}.`,
      "Next, assign a published version to its Default group (group list shows its id), then install a collector:",
      `  telflo group list --fleet ${fleet.id}`,
      `  telflo group assign --fleet ${fleet.id} --group <group-id> --config <configuration-id> --version <n>`,
      `  telflo fleet install ${fleet.id} --platform ${platform}`,
    ]
      .map(terminalText)
      .join("\n"),
  );
}

/** `telflo fleet install <fleet-id>`: the command once on stdout (a secret), the rest on stderr. */
export async function fleetInstall(client: Client, fleetId: string, options: FleetInstallOptions): Promise<void> {
  const reply = await client.api.fleets
    .createInstallCommand(requireId(fleetId, "fleet"), installRequestOf(options))
    .catch((error: unknown) => {
      throw installRefusalOf(error);
    });
  if (isJsonMode()) {
    emit(reply, () => "");
    return;
  }
  // The reply's words through terminalText; the command byte-exact: it is what to run.
  writeErr(terminalText(`# ${reply.platform} install for ${reply.fleetType} fleet ${reply.fleetId}, group "${reply.groupName}" (${reply.groupId})`));
  if (reply.expiresAt !== null) writeErr(terminalText(`# The command's link works until ${reply.expiresAt}.`));
  for (const note of reply.notes) writeErr(`# ${terminalText(note)}`);
  writeErr("");
  writeOut(reply.command);
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function registerFleetCommands(program: Command): void {
  const fleet = program.command("fleet").description("List, create and install into the organization's fleets (their groups: telflo group)");

  fleet
    .command("list")
    .description("List the organization's fleets")
    .action(() => fleetList(requireClient()));

  fleet
    .command("create")
    .description("Create a fleet (its connection token is revealed in the browser; fleet install answers a ready command)")
    .requiredOption("--label <label>", "the fleet's label (unique in the organization)")
    .addOption(new Option("--type <type>", "the fleet's type").choices(FLEET_TYPES).makeOptionMandatory())
    .addOption(new Option("--expires-in <lifetime>", "the connection token's lifetime (default never)").choices(FLEET_TOKEN_EXPIRIES))
    .action((options: CreateFleetOptions) => fleetCreate(requireClient(), options));

  fleet
    .command("install")
    .description(
      "Print the command that installs a collector into a fleet (docker or linux for a server fleet, kubernetes for a " +
        "kubernetes-supervisor fleet). The command holds the fleet's credentials: keep it secret.",
    )
    .argument("<fleet-id>", "the fleet's id (telflo fleet list)")
    .addOption(new Option("--platform <platform>", "where the collector runs").choices(INSTALL_PLATFORMS).makeOptionMandatory())
    .option("--group <id>", "the collector group it joins (default: a server fleet's Default group, a Kubernetes fleet's only group)")
    .option("--display-name <name>", "docker, linux: the name shown for this collector")
    .addOption(new Option("--arch <arch>", "linux: the host's architecture (the server's default: amd64)").choices(INSTALL_ARCHES))
    .option("--root-path <dir>", "linux: the install folder (the server's default: /etc/otelcol)")
    .option("--no-systemd", "linux: run the collector in the foreground instead of as a systemd service")
    .option("--env <NAME=value>", "a variable the configuration reads (repeatable)", collect, [] as string[])
    .action((fleetId: string, options: FleetInstallOptions) => {
      // The usage checks (a malformed id, a flag for another platform, a malformed --env) are exit 2 before the login is read.
      requireId(fleetId, "fleet");
      installRequestOf(options);
      return fleetInstall(requireClient(), fleetId, options);
    });
}
