import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PublicInstallRequestSchema } from "@telflo/contracts";
import { TelfloApiError } from "@telflo/client";
import { EXIT, ExitError } from "../output.js";
import {
  createFleetRequestOf,
  DISPLAY_NAME_PLATFORM_MESSAGE,
  ENV_FLAG_MESSAGE,
  installRefusalOf,
  installRequestOf,
  LINUX_ONLY_MESSAGE,
  NO_GROUP_MESSAGE,
  parseEnvFlags,
  SEVERAL_GROUPS_MESSAGE,
} from "./fleets.js";

/*
 * The fleet commands' bodies and words. The choices are held to the API's
 * at compile time (everyOf); the calls are the client's.
 */

const GROUP = "4f2a3b5c-6d7e-4f80-9bac-1d2e3f4a5b6c";

describe("parseEnvFlags", () => {
  it("parses NAME=value in order, the value keeping any =", () => {
    expect(parseEnvFlags(["A=1", "B=x=y", "C="])).toEqual([
      { name: "A", value: "1" },
      { name: "B", value: "x=y" },
      { name: "C", value: "" },
    ]);
    expect(parseEnvFlags(undefined)).toEqual([]);
  });

  it("refuses a flag with no name or no = by its position, never echoing it (exit 2)", () => {
    for (const [flags, position] of [
      [["A=1", "SECRET-VALUE"], 2],
      [["=SECRET-VALUE"], 1],
    ] as const) {
      const error = (() => {
        try {
          parseEnvFlags(flags);
        } catch (caught) {
          return caught as ExitError;
        }
        throw new Error("expected a refusal");
      })();
      expect(error).toBeInstanceOf(ExitError);
      expect(error.exitCode).toBe(EXIT.USAGE);
      expect(error.message).toBe(ENV_FLAG_MESSAGE(position));
      expect(error.message.includes("SECRET-VALUE")).toBe(false);
    }
  });
});

describe("installRequestOf (the install command's body)", () => {
  it("docker: only what was given, env as a list", () => {
    const body = installRequestOf({ platform: "docker", displayName: "web-1", env: ["API_KEY=k"], systemd: true });
    expect(body).toEqual({ platform: "docker", displayName: "web-1", env: [{ name: "API_KEY", value: "k" }] });
    expect(installRequestOf({ platform: "docker", systemd: true })).toEqual({ platform: "docker" });
    expect(PublicInstallRequestSchema.safeParse(body).success).toBe(true);
  });

  it("linux: arch, rootPath and systemd only when given (the API defaults them)", () => {
    const defaults = installRequestOf({ platform: "linux", systemd: true });
    expect(defaults).toEqual({ platform: "linux" });
    expect(PublicInstallRequestSchema.safeParse(defaults).success).toBe(true);
    const given = installRequestOf({
      platform: "linux",
      group: GROUP.toUpperCase(),
      displayName: "edge-1",
      arch: "arm64",
      rootPath: "/opt/otelcol",
      systemd: false,
      env: ["DD_API_KEY=abc", "REGION=eu=west"],
    });
    expect(given).toEqual({
      platform: "linux",
      groupId: GROUP,
      displayName: "edge-1",
      arch: "arm64",
      rootPath: "/opt/otelcol",
      systemd: false,
      env: [
        { name: "DD_API_KEY", value: "abc" },
        { name: "REGION", value: "eu=west" },
      ],
    });
    expect(PublicInstallRequestSchema.safeParse(given).success).toBe(true);
    // commander leaves systemd undefined when the command isn't commander's: nothing sent.
    expect(installRequestOf({ platform: "linux" })).toEqual({ platform: "linux" });
  });

  it("kubernetes: the group and env only", () => {
    const body = installRequestOf({ platform: "kubernetes", group: GROUP, env: ["A=1"], systemd: true });
    expect(body).toEqual({ platform: "kubernetes", groupId: GROUP, env: [{ name: "A", value: "1" }] });
    expect(PublicInstallRequestSchema.safeParse(body).success).toBe(true);
  });

  it("refuses linux's flags on another platform, a display name on kubernetes, and a malformed group (exit 2)", () => {
    for (const options of [
      { platform: "docker", arch: "arm64" },
      { platform: "docker", rootPath: "/opt" },
      { platform: "kubernetes", systemd: false },
    ] as const) {
      expect(() => installRequestOf(options)).toThrow(LINUX_ONLY_MESSAGE);
    }
    expect(() => installRequestOf({ platform: "kubernetes", displayName: "x" })).toThrow(DISPLAY_NAME_PLATFORM_MESSAGE);
    expect(() => installRequestOf({ platform: "docker", group: "default" })).toThrow(expect.objectContaining({ exitCode: EXIT.USAGE }));
  });
});

describe("installRefusalOf", () => {
  it("says a group-less fleet needs telflo group assign, and lists the canonical ids of several groups", () => {
    const other = randomUUID();
    const words = "This fleet has several groups: name the group to install in groupId.";
    const none = installRefusalOf(new TelfloApiError(422, "collector_group_required", words, { groupIds: [] }));
    expect(none).toBeInstanceOf(ExitError);
    expect(none).toMatchObject({ message: NO_GROUP_MESSAGE, exitCode: EXIT.API, code: "collector_group_required", status: 422 });
    const several = installRefusalOf(new TelfloApiError(422, "collector_group_required", words, { groupIds: [GROUP.toUpperCase(), other, "not-an-id", 7] }));
    expect(several).toMatchObject({ message: SEVERAL_GROUPS_MESSAGE([GROUP, other]), exitCode: EXIT.API, code: "collector_group_required", status: 422 });
    expect(installRefusalOf(new TelfloApiError(422, "collector_group_required", words))).toMatchObject({ message: NO_GROUP_MESSAGE });
  });

  it("rewords only the words: the exit code, code and status are the refusal's own ending", () => {
    expect(installRefusalOf(new TelfloApiError(403, "collector_group_required", "Refused.", { groupIds: [] }))).toMatchObject({
      message: NO_GROUP_MESSAGE,
      exitCode: EXIT.AUTH,
      code: "collector_group_required",
      status: 403,
    });
  });

  it("passes every other refusal on as the API's", () => {
    const refused = new TelfloApiError(422, "fleet_type_not_installable", "This platform doesn't suit the fleet's type.");
    expect(installRefusalOf(refused)).toBe(refused);
    const other = new Error("x");
    expect(installRefusalOf(other)).toBe(other);
  });
});

describe("createFleetRequestOf", () => {
  it("sends the label, the type and the expiry only when given", () => {
    expect(createFleetRequestOf({ label: "prod", type: "server" })).toEqual({ label: "prod", type: "server" });
    expect(createFleetRequestOf({ label: "k8s", type: "kubernetes-supervisor", expiresIn: "1y" })).toEqual({
      label: "k8s",
      type: "kubernetes-supervisor",
      expiresIn: "1y",
    });
  });
});
