/*
 * The fleet and group commands' flags and words; the calls are the client's
 * (`api.fleets`, `workflows.createGroup`, `workflows.assignVersion`). Data
 * only: the commands print.
 *
 * - An install command's body sends Linux's `arch`, `rootPath` and
 *   `systemd` only when given: left out, the API's defaults (amd64,
 *   /etc/otelcol, a systemd service).
 * - The install command's reply is a SECRET (its `command` holds the
 *   fleet's bearer, or a link's secret): nothing here prints it, logs it or
 *   puts it in an error. A refusal is the API's fixed words, or the CLI's
 *   for `collector_group_required` (the group ids only).
 * - Env values are configuration text: never in an error (a malformed
 *   `--env` is named by its position, not echoed).
 *
 * The choices are the API's, held to the OpenAPI document at compile time
 * (`everyOf`).
 */

import { TelfloApiError, type BodyOf, type KubernetesRole } from "@telflo/client";
import { everyOf } from "../choices.js";
import { canonicalIdOf, requireId } from "@telflo/login";
import { endingOf, EXIT, ExitError } from "../output.js";

type CreateFleetRequest = BodyOf<"createFleet">;
type InstallRequest = BodyOf<"createInstallCommand">;
type LinuxInstallRequest = Extract<InstallRequest, { platform: "linux" }>;

export type FleetType = CreateFleetRequest["type"];
export type FleetTokenExpiry = NonNullable<CreateFleetRequest["expiresIn"]>;
export type InstallPlatform = InstallRequest["platform"];
export type InstallArch = NonNullable<LinuxInstallRequest["arch"]>;

/** A fleet's types. */
export const FLEET_TYPES = everyOf<FleetType>()(["server", "kubernetes-supervisor"]);
/** A new fleet's connection token's lifetimes. */
export const FLEET_TOKEN_EXPIRIES = everyOf<FleetTokenExpiry>()(["180d", "1y", "2y", "never"]);
/** Where an installed collector runs. */
export const INSTALL_PLATFORMS = everyOf<InstallPlatform>()(["docker", "linux", "kubernetes"]);
/** A Linux host's architectures. */
export const INSTALL_ARCHES = everyOf<InstallArch>()(["amd64", "arm64"]);
/** A Kubernetes group's roles (a new group's only: it's fixed once made). */
export const KUBERNETES_ROLES = everyOf<KubernetesRole>()(["node", "cluster", "gateway"]);

export const ENV_FLAG_MESSAGE = (position: number): string => `--env expects NAME=value (the --env at position ${position} has no name or no =).`;
export const LINUX_ONLY_MESSAGE = "--arch, --root-path and --no-systemd are for --platform linux.";
export const DISPLAY_NAME_PLATFORM_MESSAGE = "--display-name is for --platform docker or linux.";
/** A Kubernetes fleet with no group. */
export const NO_GROUP_MESSAGE = "This fleet has no group yet: run telflo group assign first.";
export const SEVERAL_GROUPS_MESSAGE = (groupIds: readonly string[]): string =>
  ["This fleet has several groups: pass --group <id>, one of:", ...groupIds.map((id) => `  ${id}`)].join("\n");

export interface CreateFleetOptions {
  label: string;
  type: FleetType;
  expiresIn?: FleetTokenExpiry | undefined;
}

export interface FleetInstallOptions {
  platform: InstallPlatform;
  group?: string | undefined;
  displayName?: string | undefined;
  arch?: InstallArch | undefined;
  rootPath?: string | undefined;
  /** commander's `--no-systemd`: true unless it was given. */
  systemd?: boolean | undefined;
  /** Each `--env NAME=value`, in the order given. */
  env?: readonly string[] | undefined;
}

/** `--env NAME=value` flags as the install's list (the value may hold `=`); a flag with no name or no `=` is exit 2, never echoed. */
export function parseEnvFlags(flags: readonly string[] | undefined): Array<{ name: string; value: string }> {
  return (flags ?? []).map((flag, index) => {
    const equals = flag.indexOf("=");
    if (equals <= 0) throw new ExitError(ENV_FLAG_MESSAGE(index + 1), EXIT.USAGE);
    return { name: flag.slice(0, equals), value: flag.slice(equals + 1) };
  });
}

/** A new fleet's body: the lifetime only when given. */
export function createFleetRequestOf(options: CreateFleetOptions): CreateFleetRequest {
  return { label: options.label, type: options.type, ...(options.expiresIn === undefined ? {} : { expiresIn: options.expiresIn }) };
}

/** The install command's body from the flags: Linux's three fields only when given, the other platforms' none of them. */
export function installRequestOf(options: FleetInstallOptions): InstallRequest {
  const linuxFlagGiven = options.arch !== undefined || options.rootPath !== undefined || options.systemd === false;
  if (options.platform !== "linux" && linuxFlagGiven) throw new ExitError(LINUX_ONLY_MESSAGE, EXIT.USAGE);
  if (options.platform === "kubernetes" && options.displayName !== undefined) throw new ExitError(DISPLAY_NAME_PLATFORM_MESSAGE, EXIT.USAGE);
  const env = parseEnvFlags(options.env);
  const shared = {
    ...(options.group === undefined ? {} : { groupId: requireId(options.group, "group") }),
    ...(env.length === 0 ? {} : { env }),
  };
  const displayName = options.displayName === undefined ? {} : { displayName: options.displayName };
  switch (options.platform) {
    case "docker":
      return { platform: "docker", ...shared, ...displayName };
    case "linux":
      return {
        platform: "linux",
        ...shared,
        ...displayName,
        ...(options.arch === undefined ? {} : { arch: options.arch }),
        ...(options.rootPath === undefined ? {} : { rootPath: options.rootPath }),
        ...(options.systemd === false ? { systemd: false } : {}),
      };
    case "kubernetes":
      return { platform: "kubernetes", ...shared };
  }
}

/** `collector_group_required`'s ids, the canonical ones only (they're printed). */
function groupIdsOf(details: unknown): string[] {
  const groupIds = (details as { groupIds?: unknown } | null | undefined)?.groupIds;
  if (!Array.isArray(groupIds)) return [];
  return groupIds.flatMap((id) => {
    const canonical = typeof id === "string" ? canonicalIdOf(id) : undefined;
    return canonical === undefined ? [] : [canonical];
  });
}

/**
 * An install command's refusal in the CLI's words: `collector_group_required`
 * names none (run telflo group assign) or the group ids to choose from,
 * keeping the refusal's exit code, code and status. Anything else as it is.
 */
export function installRefusalOf(error: unknown): unknown {
  if (!(error instanceof TelfloApiError) || error.code !== "collector_group_required") return error;
  const groupIds = groupIdsOf(error.details);
  const ending = endingOf(error);
  return new ExitError(groupIds.length === 0 ? NO_GROUP_MESSAGE : SEVERAL_GROUPS_MESSAGE(groupIds), ending.exitCode, ending.code, error.status);
}
