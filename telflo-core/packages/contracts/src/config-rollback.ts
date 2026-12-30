import { z } from "zod";
import type { FleetType } from "./fleets.js";

/*
 * How a fleet answers a collector that fails to apply a configuration: the
 * opamp-server's `config_rollback` setting, its words on the wire. An
 * organization's default takes the same values for the fleets it creates.
 * The words here are the platform's fixed copy, shown by the web app and the
 * API's refusals alike.
 */

export const FLEET_CONFIG_ROLLBACKS = ["telflo_rollback", "no_rollback", "supervisor_rollback"] as const;

export type FleetConfigRollback = (typeof FLEET_CONFIG_ROLLBACKS)[number];

export const FleetConfigRollbackSchema = z.enum(FLEET_CONFIG_ROLLBACKS);

export const CONFIG_ROLLBACK_LABELS: Record<FleetConfigRollback, string> = {
  telflo_rollback: "Telflo rolls back",
  no_rollback: "No rollback",
  supervisor_rollback: "Supervisor rolls back",
};

/**
 * The first collector version whose supervisor can roll back itself, on a
 * Linux install, with Telflo's supervisor configuration: before 0.161.0 the
 * supervisor reports no configuration status and keeps no last working
 * configuration without reports_remote_config, which Telflo never sets.
 */
export const SUPERVISOR_ROLLBACK_LINUX_FLOOR = "0.161.0";

/**
 * The first collector version whose image carries the entrypoint that writes
 * the supervisor's rollback keys (container and Helm installs).
 */
export const SUPERVISOR_ROLLBACK_IMAGE_FLOOR = "0.163.0";

export const CONFIG_ROLLBACK_DESCRIPTIONS: Record<FleetConfigRollback, string> = {
  telflo_rollback: "When a collector fails to apply a configuration, Telflo sends it the last configuration that worked.",
  supervisor_rollback: `The collector's supervisor restores its last working configuration itself; Telflo records it. Needs collector version ${SUPERVISOR_ROLLBACK_LINUX_FLOOR} or later on Linux, and ${SUPERVISOR_ROLLBACK_IMAGE_FLOOR} or later for containers and Kubernetes.`,
  no_rollback: "A failed configuration is recorded and left in place.",
};

/** Which floor applies: a Linux install's, or an image's (container and Kubernetes). */
export type RollbackInstallKind = "linux" | "image";

/** True when `version` (numeric x.y.z) is at or above `floor`; a version that isn't x.y.z is false. */
export function versionAtLeast(version: string, floor: string): boolean {
  const parse = (text: string): number[] | null => (/^\d+\.\d+\.\d+$/.test(text) ? text.split(".").map(Number) : null);
  const have = parse(version);
  const want = parse(floor);
  if (have === null || want === null) return false;
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i]! > want[i]!;
  }
  return true;
}

/** The refusal's words, or null: only `supervisor_rollback` below the kind's floor has a problem. */
export function rollbackFloorProblem(
  mode: FleetConfigRollback,
  collectorVersion: string,
  kind: RollbackInstallKind,
): string | null {
  if (mode !== "supervisor_rollback") return null;
  if (kind === "linux") {
    return versionAtLeast(collectorVersion, SUPERVISOR_ROLLBACK_LINUX_FLOOR)
      ? null
      : `Supervisor rollback needs collector version ${SUPERVISOR_ROLLBACK_LINUX_FLOOR} or later.`;
  }
  return versionAtLeast(collectorVersion, SUPERVISOR_ROLLBACK_IMAGE_FLOOR)
    ? null
    : `Supervisor rollback needs collector version ${SUPERVISOR_ROLLBACK_IMAGE_FLOOR} or later for container and Kubernetes installs.`;
}

/** Kubernetes fleets install from the collector image; server fleets on Linux. */
export function rollbackKindOfFleet(type: FleetType): RollbackInstallKind {
  return type === "kubernetes-supervisor" ? "image" : "linux";
}
