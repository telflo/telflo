import { describe, expect, it } from "vitest";
import {
  CONFIG_ROLLBACK_DESCRIPTIONS,
  CONFIG_ROLLBACK_LABELS,
  FLEET_CONFIG_ROLLBACKS,
  FleetConfigRollbackSchema,
  rollbackFloorProblem,
  rollbackKindOfFleet,
  SUPERVISOR_ROLLBACK_IMAGE_FLOOR,
  SUPERVISOR_ROLLBACK_LINUX_FLOOR,
  versionAtLeast,
} from "./config-rollback.js";

describe("versionAtLeast", () => {
  it("compares x.y.z numerically", () => {
    expect(versionAtLeast("0.157.0", "0.157.0")).toBe(true);
    expect(versionAtLeast("0.156.9", "0.157.0")).toBe(false);
    expect(versionAtLeast("0.1000.0", "0.157.0")).toBe(true);
    expect(versionAtLeast("1.0.0", "0.163.0")).toBe(true);
  });

  it("is false for a version that is not x.y.z", () => {
    expect(versionAtLeast("abc", "0.157.0")).toBe(false);
  });
});

describe("rollbackFloorProblem", () => {
  it("is null unless the mode is supervisor_rollback", () => {
    expect(rollbackFloorProblem("telflo_rollback", "0.100.0", "linux")).toBeNull();
    expect(rollbackFloorProblem("no_rollback", "0.100.0", "image")).toBeNull();
  });

  it("names each kind's floor", () => {
    expect(rollbackFloorProblem("supervisor_rollback", "0.156.0", "linux")).toBe(
      "Supervisor rollback needs collector version 0.161.0 or later.",
    );
    // Before 0.161.0 the supervisor keeps no last working configuration without reports_remote_config, which Telflo never sets.
    expect(rollbackFloorProblem("supervisor_rollback", "0.160.0", "linux")).toBe("Supervisor rollback needs collector version 0.161.0 or later.");
    expect(rollbackFloorProblem("supervisor_rollback", "0.162.0", "linux")).toBeNull();
    expect(rollbackFloorProblem("supervisor_rollback", "0.162.0", "image")).toBe(
      `Supervisor rollback needs collector version ${SUPERVISOR_ROLLBACK_IMAGE_FLOOR} or later for container and Kubernetes installs.`,
    );
  });
});

describe("rollbackKindOfFleet", () => {
  it("maps fleet types to install kinds", () => {
    expect(rollbackKindOfFleet("kubernetes-supervisor")).toBe("image");
    expect(rollbackKindOfFleet("server")).toBe("linux");
  });
});

describe("modes", () => {
  it("rejects an unknown mode", () => {
    expect(FleetConfigRollbackSchema.safeParse("other").success).toBe(false);
    expect(FleetConfigRollbackSchema.safeParse("supervisor_rollback").success).toBe(true);
  });

  it("has a label and a description for every mode", () => {
    for (const mode of FLEET_CONFIG_ROLLBACKS) {
      expect(CONFIG_ROLLBACK_LABELS[mode]).toBeTruthy();
      expect(CONFIG_ROLLBACK_DESCRIPTIONS[mode]).toBeTruthy();
    }
  });

  it("words the supervisor mode with both floors", () => {
    const words = CONFIG_ROLLBACK_DESCRIPTIONS.supervisor_rollback;
    expect(words).toContain(SUPERVISOR_ROLLBACK_LINUX_FLOOR);
    expect(words).toContain(SUPERVISOR_ROLLBACK_IMAGE_FLOOR);
    expect(words).toBe(
      "The collector's supervisor restores its last working configuration itself; Telflo records it. Needs collector version 0.161.0 or later on Linux, and 0.163.0 or later for containers and Kubernetes.",
    );
  });
});
